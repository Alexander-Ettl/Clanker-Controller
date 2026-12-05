(function () {
  'use strict';
  const REDUCED_MOTION = window.ClankerEffects?.motion ?? matchMedia('(prefers-reduced-motion: reduce)');

  const vscode = acquireVsCodeApi();
  let atlasConnected = false;
  let panelVisible = true;
  function syncWebviewVisibility() {
    const hidden = document.hidden || !panelVisible;
    if (document.documentElement.hasAttribute('data-webview-hidden') === hidden) return;
    document.documentElement.toggleAttribute('data-webview-hidden', hidden);
    document.dispatchEvent(new Event('clanker-webview-visibility'));
  }
  document.addEventListener('visibilitychange', syncWebviewVisibility);
  syncWebviewVisibility();

  const AGENT_IDS = window.PROVIDER_IDS || ['claude', 'codex', 'gemini']; // the extension's provider registry (agent-icons.js)
  const AGENT_NAMES = window.AGENT_NAMES || { claude: 'Claude Code', codex: 'Codex', gemini: 'Antigravity' };
  const terminalBtn = document.getElementById('terminalBtn');
  const newChatBtn = document.getElementById('newChatBtn');
  const historyBtn = document.getElementById('historyBtn');
  const AGENT_ICONS = window.AGENT_ICONS || {};
  // Auto's mark: the Prism, one glass crystal split into the three providers' colours, rotated 90° clockwise
  // to point right like a play button. Each read gets its own ids, as with AGENT_ICONS, so a copy inside a
  // closed menu never leaves another one without its gradients.
  const AUTO_ICON_SVG = window.AUTO_ICON_SVG; // the Auto triangle, defined once in agent-icons.js
  let autoIconCopy = 0;
  const autoIcon = () => { const n = ++autoIconCopy; return AUTO_ICON_SVG.replace(/\bid="([^"]+)"/g, `id="$1-${n}"`).replace(/url\(#([^)]+)\)/g, `url(#$1-${n})`); };
  // Composer model picker: 'auto' plus lib/model-catalog.js (injected by the host).
  const MODEL_OPTIONS = [{ id: 'auto', agent: 'auto', label: 'Auto', hint: 'Best available favorite for each task' }, ...(window.MODEL_CATALOG || [])];
  let availableModels = window.AVAILABLE_MODELS || [];
  let pendingModelId = null;
  const modelPickerBtn = document.getElementById('modelPill');

  const promptInput = document.getElementById('promptInput');
  const sendBtn = document.getElementById('sendBtn');
  const micBtn = document.getElementById('micBtn');
  const micWrap = document.getElementById('micWrap');
  const polishBtn = document.getElementById('polishBtn');
  polishBtn.disabled = !promptInput.value.trim();
  const transcriptEl = document.getElementById('transcript');

  let activeModelId = 'auto';
  let activeAgent = 'auto';
  let lastQuotas = {};
  let currentAssistantBubble = null;
  // Each exchange (your message, its steps, the answer) lives in one .turn group
  // with a rail down its left side; the running turn's parts are appended into it.
  let currentTurnEl = null;
  const turnHost = () => (currentTurnEl?.isConnected ? currentTurnEl : transcriptEl);
  let openToolCard = null;
  let attachments = [];
  const pendingAttachments = new Map();
  const pendingUriDrops = new Map();
  let waitingToSend = null;
  let emptyMascot = null;
  const chatDrafts = new Map();
  const projectBar = document.createElement('div');
  projectBar.className = 'project-toolbar'; projectBar.hidden = true;
  const projectBtn = document.createElement('button');
  projectBtn.type = 'button'; projectBtn.className = 'project-picker'; projectBtn.textContent = 'Choose project';
  projectBtn.setAttribute('aria-label', 'Choose project');
  projectBtn.addEventListener('click', () => { if (editingQueue) finishQueueEdit(); vscode.postMessage({ type: 'chooseProject' }); });
  projectBar.append(projectBtn);
  // This chat's git worktree (/worktree new): its branch and how many files it has changed. Hidden for a chat in the project folder.
  const worktreeChip = document.createElement('button');
  worktreeChip.type = 'button'; worktreeChip.className = 'worktree-chip'; worktreeChip.hidden = true;
  worktreeChip.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="4.5" cy="3.5" r="1.6"/><circle cx="4.5" cy="12.5" r="1.6"/><circle cx="11.5" cy="6" r="1.6"/><path d="M4.5 5.1v5.8M11.5 7.6c0 2.6-3 2.2-7 3.6"/></svg><span></span>';
  worktreeChip.addEventListener('click', () => vscode.postMessage({ type: 'worktreeMenu' }));
  projectBar.append(worktreeChip);
  // The right rail is one unified Projects tree: Project Folders -> Projects -> Chats dropdowns.
  // Clicking a project toggles its chats dropdown; clicking a folder toggles its projects; clicking a chat restores it.
  // Each chat sits beneath its project, so individual chat bubbles lead with their provider logo instead of repeating the project icon.
  const projectList = document.createElement('div');
  projectList.className = 'project-pill'; projectList.setAttribute('role', 'tree');
  let railPinnedProjects = [], railProjectFolders = [], projectModal = null;
  let railProjectsLoaded = false;
  // A pushpin standing upright: the head fills when pinned (CSS), the needle stays a line.
  const PIN_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path class="pin-head" d="M9.2 3.5h5.6l-.5 6 3.2 3.6H6.5l3.2-3.6z"/><path d="M12 13.1v7.4"/></svg>';
  const SEARCH_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/></svg>';
  const PLUS_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M8 3v10M3 8h10"/></svg>';
  const CHEVRON_DOWN_SVG = '<svg viewBox="0 0 10 6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m1.5 1.2 3.5 3.6 3.5-3.6"/></svg>';
  const PROJECT_FOLDER_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 5.2A1.7 1.7 0 0 1 3.7 3.5h2.2l1.4 1.6h5A1.7 1.7 0 0 1 14 6.8v4.5a1.7 1.7 0 0 1-1.7 1.7H3.7A1.7 1.7 0 0 1 2 11.3z"/></svg>';
  const PROJECT_FOLDER_OPEN_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4.5 9.8 3.5-3.6 3.5 3.6"/></svg>';
  const UNASSIGNED_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 9.5V5.2A1.7 1.7 0 0 1 4.2 3.5h7.6a1.7 1.7 0 0 1 1.7 1.7v4.3l-1.3 2.8a1.2 1.2 0 0 1-1.1.7H4.9a1.2 1.2 0 0 1-1.1-.7z"/><path d="M2.6 9.5h3.1l1 1.6h2.6l1-1.6h3.1"/></svg>';
  const projectFocus = document.createElement('span');
  projectFocus.className = 'project-focus'; projectFocus.setAttribute('aria-hidden', 'true');
  const railIconsLoaded = new Map(); // icon data URI -> whether it is too dark to read on the tile
  // A mostly dark glyph (a black logo) vanishes on the dark tile, so it gets a light plate; coloured and light icons sit bare.
  window.isDarkIcon = isDarkIcon; // Settings > Project icons judges its previews the same way
  function isDarkIcon(image) {
    try {
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 16;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      context.drawImage(image, 0, 0, 16, 16);
      const data = context.getImageData(0, 0, 16, 16).data;
      let light = 0, weight = 0;
      for (let at = 0; at < data.length; at += 4) { const alpha = data[at + 3] / 255; light += alpha * (0.2126 * data[at] + 0.7152 * data[at + 1] + 0.0722 * data[at + 2]) / 255; weight += alpha; }
      return weight > 0 && light / weight < 0.4;
    } catch { return false; }
  }
  let railProjects = [], railActiveProject = null, railChatId = null, railSessions = [], railWorking = null, railWorkingShown = null;
  const savedRailState = (() => { try { return vscode.getState?.() || {}; } catch { return {}; } })();
  const railExpandedProjectIds = new Set(
    Array.isArray(savedRailState.railExpandedProjectIds)
      ? savedRailState.railExpandedProjectIds.filter((id) => typeof id === 'string')
      : (typeof savedRailState.railExpandedProjectId === 'string' ? [savedRailState.railExpandedProjectId] : []),
  );
  // Any number of folders can be open at once, like the Explorer; the old single-id state is carried over.
  const railExpandedFolderIds = new Set(
    Array.isArray(savedRailState.railExpandedFolderIds)
      ? savedRailState.railExpandedFolderIds.filter((id) => typeof id === 'string')
      : (typeof savedRailState.railExpandedFolderId === 'string' ? [savedRailState.railExpandedFolderId] : []),
  );
  const FOLDER_MAX_DEPTH = 12; // mirrors lib/project-folders.js
  let railLastAutoProject = null;
  const railUserCollapsedProjects = new Set();
  let railWasExpandedProjects = new Set();
  let railWasExpandedFolders = new Set();
  let railDraggingFolderId = null;
  let railPendingRenameFolderIds = null; // folder ids present before a drag-create so we auto-rename the new one
  let railDraggingProjectId = null;
  let railDraggingFromFolderId = null;
  const saveRailTreeState = () => {
    try {
      const prev = vscode.getState?.() || {};
      vscode.setState?.({ ...prev, railExpandedProjectIds: [...railExpandedProjectIds], railExpandedFolderIds: [...railExpandedFolderIds] });
    } catch { /* webview state optional in headless tests */ }
  };
  const folderContainingProject = (projectId) => railProjectFolders.find((folder) => Array.isArray(folder.projectIds) && folder.projectIds.includes(projectId)) || null;
  const folderById = (id) => railProjectFolders.find((folder) => folder.id === id) || null;
  /** Opens a folder and every folder above it, so whatever sits inside is on screen. */
  const expandFolderChain = (folderId) => {
    for (let at = folderById(folderId), hops = 0; at && hops <= railProjectFolders.length; at = at.parentId ? folderById(at.parentId) : null, hops++) railExpandedFolderIds.add(at.id);
  };
  const folderPathLabel = (folder) => {
    const names = [];
    for (let at = folder, hops = 0; at && hops <= railProjectFolders.length; at = at.parentId ? folderById(at.parentId) : null, hops++) names.unshift(at.name);
    return names.join(' / ');
  };
  const folderDescendantIds = (folderId) => {
    const out = new Set();
    const queue = [folderId];
    while (queue.length) {
      const parent = queue.shift();
      for (const folder of railProjectFolders) if (folder.parentId === parent && !out.has(folder.id)) { out.add(folder.id); queue.push(folder.id); }
    }
    return out;
  };
  const folderDepthOf = (folderId) => {
    let depth = 0;
    for (let at = folderById(folderId); at && depth <= railProjectFolders.length; at = at.parentId ? folderById(at.parentId) : null) depth++;
    return depth;
  };
  const folderHeightOf = (folderId) => railProjectFolders.reduce((best, folder) => (folder.parentId === folderId ? Math.max(best, 1 + folderHeightOf(folder.id)) : best), 1);
  /** Whether a folder may be dropped into `parentId` (null = top level): never into itself or its own subfolders, and not past the depth limit. */
  const canMoveFolderTo = (folderId, parentId) => {
    if (!folderById(folderId)) return false;
    if (!parentId) return true;
    if (parentId === folderId || !folderById(parentId) || folderDescendantIds(folderId).has(parentId)) return false;
    return folderDepthOf(parentId) + folderHeightOf(folderId) <= FOLDER_MAX_DEPTH;
  };
  function syncActiveRailBranch() {
    if (!railActiveProject) return;
    if (railActiveProject !== railLastAutoProject) {
      railLastAutoProject = railActiveProject;
      railUserCollapsedProjects.delete(railActiveProject);
      railExpandedProjectIds.add(railActiveProject);
      const parentFolder = folderContainingProject(railActiveProject);
      if (parentFolder) expandFolderChain(parentFolder.id);
      saveRailTreeState();
    } else if (!railExpandedProjectIds.has(railActiveProject) && !railUserCollapsedProjects.has(railActiveProject)) {
      railExpandedProjectIds.add(railActiveProject);
      const parentFolder = folderContainingProject(railActiveProject);
      if (parentFolder) expandFolderChain(parentFolder.id);
      saveRailTreeState();
    }
  }
  const railPath = (file) => String(file || '').replace(/\\/g, '/').toLowerCase();
  function noteWorkingFile(file) {
    if (!file || !/^([a-z]:[\\/]|\/)/i.test(file)) return;
    const target = railPath(file);
    const hit = railProjects.filter((project) => project.root).map((project) => ({ id: project.id, root: railPath(project.root).replace(/\/$/, '') }))
      .sort((a, b) => b.root.length - a.root.length).find((item) => target === item.root || target.startsWith(`${item.root}/`));
    if (hit && hit.id !== railWorking) { railWorking = hit.id; renderProjectList(); }
  }
  const projectMonogram = (name) => {
    const words = String(name || '?').split(/[\s\-_.]+/).filter(Boolean);
    return (words.length > 1 ? words[0][0] + words[1][0] : (words[0] || '?').slice(0, 2)).replace(/^./, (c) => c.toUpperCase());
  };
  const projectHue = (id) => { let hash = 2166136261; for (const char of String(id)) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619); return (hash >>> 0) % 360; };
  let projectPeekCount = 0, projectEditing = false; // a rename in progress keeps the list as it is until it ends
  const projectPeekShapes = new ResizeObserver((entries) => entries.forEach(({ target, contentRect }) => {
    if (!contentRect.width || !window.bubbleOutline) return;
    const h = Math.round(contentRect.height) || 36;
    const outline = window.bubbleOutline(contentRect.width, h, 0); // no tail: the tile's squircle at the card's width
    target.querySelectorAll('.project-peek-shape path').forEach((path) => path.setAttribute('d', outline));
  }));
  function projectMark(project) {
    const mark = document.createElement('span');
    mark.className = 'project-mark'; mark.textContent = projectMonogram(project.name);
    if (project.iconUri) {
      // The project's own favicon replaces the initials once it has loaded; if it never does, the initials stay.
      const icon = document.createElement('img');
      icon.className = 'project-icon'; icon.alt = ''; icon.draggable = false;
      const show = () => { icon.classList.toggle('is-dark', railIconsLoaded.get(project.iconUri)); mark.replaceChildren(icon); };
      icon.addEventListener('load', () => { if (!railIconsLoaded.has(project.iconUri)) railIconsLoaded.set(project.iconUri, isDarkIcon(icon)); show(); });
      icon.src = project.iconUri;
      if (railIconsLoaded.has(project.iconUri)) show(); // a rebuild of the list never flashes the initials
    }
    return mark;
  }

  // ---------- Top-left floating project anchor + Liquid Glass switcher (rail mode) ----------
  const ANCHOR_CHECK_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3.5 8.5 3 3 6-6.5"/></svg>';
  const WORKTREE_BRANCH_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="4.5" cy="3.5" r="1.6"/><circle cx="4.5" cy="12.5" r="1.6"/><circle cx="11.5" cy="6" r="1.6"/><path d="M4.5 5.1v5.8M11.5 7.6c0 2.6-3 2.2-7 3.6"/></svg>';
  const projectAnchor = document.createElement('div');
  projectAnchor.id = 'projectAnchor';
  projectAnchor.className = 'project-anchor';
  projectAnchor.hidden = true;
  projectAnchor.innerHTML = `<button type="button" class="project-anchor-pill" id="projectAnchorBtn" aria-haspopup="dialog" aria-expanded="false" aria-controls="projectAnchorMenu"><span class="project-anchor-mark" aria-hidden="true"></span><span class="project-anchor-name">Choose project</span><span class="project-anchor-chev" aria-hidden="true">${CHEVRON_DOWN_SVG}</span></button><button type="button" class="project-anchor-wt" id="projectAnchorWt" hidden>${WORKTREE_BRANCH_SVG}<span class="project-anchor-wt-label"></span></button>`;
  const projectAnchorBtn = projectAnchor.querySelector('#projectAnchorBtn');
  const projectAnchorMark = projectAnchor.querySelector('.project-anchor-mark');
  const projectAnchorName = projectAnchor.querySelector('.project-anchor-name');
  const projectAnchorWt = projectAnchor.querySelector('#projectAnchorWt');
  const projectAnchorMenu = document.createElement('div');
  projectAnchorMenu.id = 'projectAnchorMenu';
  projectAnchorMenu.className = 'project-anchor-menu';
  projectAnchorMenu.setAttribute('role', 'dialog');
  projectAnchorMenu.setAttribute('aria-label', 'Switch project');
  projectAnchorMenu.hidden = true;
  projectAnchorMenu.innerHTML = `<div class="project-anchor-search">${SEARCH_SVG}<input type="search" class="project-anchor-input" placeholder="Switch project\u2026" aria-label="Filter projects" autocomplete="off" spellcheck="false"></div><div class="project-anchor-list" role="listbox" aria-label="Projects"></div><div class="project-anchor-foot"><button type="button" class="project-anchor-foot-btn" data-action="add">${PLUS_SVG}<span>Add project</span></button><span class="project-anchor-foot-right"><button type="button" class="project-anchor-foot-btn is-icon" data-action="explorer" title="Open current project in Explorer" aria-label="Open current project in Explorer" hidden>${PROJECT_FOLDER_SVG}</button><button type="button" class="project-anchor-foot-btn" data-action="all">All projects</button></span></div>`;
  const projectAnchorInput = projectAnchorMenu.querySelector('.project-anchor-input');
  const projectAnchorList = projectAnchorMenu.querySelector('.project-anchor-list');
  const projectAnchorExplorerBtn = projectAnchorMenu.querySelector('[data-action="explorer"]');
  let projectAnchorLastId = null;
  let projectAnchorFocusIdx = 0;

  if (document.body.classList.contains('has-rail')) {
    document.body.append(projectAnchor, projectAnchorMenu);
  }

  function closeProjectAnchorMenu({ returnFocus = false } = {}) {
    if (projectAnchorMenu.hidden) return;
    projectAnchorMenu.hidden = true;
    projectAnchorBtn.setAttribute('aria-expanded', 'false');
    projectAnchor.classList.remove('is-open');
    projectAnchorInput.value = '';
    if (returnFocus) projectAnchorBtn.focus();
  }

  function sortedAnchorProjects() {
    const query = projectAnchorInput.value.trim().toLowerCase();
    const byProject = new Map();
    for (const s of railSessions) {
      if (!s.projectId) continue;
      let st = byProject.get(s.projectId);
      if (!st) { st = { count: 0, running: false, waiting: false, latestAt: 0 }; byProject.set(s.projectId, st); }
      st.count++;
      if (s.state === 'running') st.running = true;
      if (s.state === 'waiting') st.waiting = true;
      const at = Date.parse(s.updatedAt) || 0;
      if (at > st.latestAt) st.latestAt = at;
    }
    return railProjects
      .filter((p) => !query || p.name.toLowerCase().includes(query) || String(p.root || '').toLowerCase().includes(query))
      .map((p) => ({
        project: p,
        active: p.id === railActiveProject,
        pinned: railPinnedProjects.includes(p.id),
        stats: byProject.get(p.id) || { count: 0, running: false, waiting: false, latestAt: 0 },
      }))
      .sort((a, b) => {
        if (a.active !== b.active) return a.active ? -1 : 1;
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        const aLive = a.stats.waiting || a.stats.running;
        const bLive = b.stats.waiting || b.stats.running;
        if (aLive !== bLive) return aLive ? -1 : 1;
        if (a.stats.latestAt !== b.stats.latestAt) return b.stats.latestAt - a.stats.latestAt;
        return a.project.name.localeCompare(b.project.name);
      });
  }

  function switchProjectFromAnchor(project) {
    closeProjectAnchorMenu();
    if (!project) return;
    railExpandedProjectIds.add(project.id);
    railUserCollapsedProjects.delete(project.id);
    const parentFolder = folderContainingProject(project.id);
    if (parentFolder) expandFolderChain(parentFolder.id);
    saveRailTreeState();
    renderProjectList();
    if (project.id !== railActiveProject) {
      if (editingQueue) finishQueueEdit();
      vscode.postMessage({ type: 'openProject', projectId: project.id });
    }
  }

  function renderProjectAnchorMenu() {
    const entries = sortedAnchorProjects();
    if (projectAnchorFocusIdx >= entries.length) projectAnchorFocusIdx = Math.max(0, entries.length - 1);
    const activeProj = railProjects.find((p) => p.id === railActiveProject);
    projectAnchorExplorerBtn.hidden = !activeProj?.root;
    if (!entries.length) {
      projectAnchorList.innerHTML = '<div class="project-anchor-empty">No matching projects</div>';
      return;
    }
    const nodes = entries.map((entry, idx) => {
      const { project, active, stats } = entry;
      const row = document.createElement('div');
      row.className = `project-anchor-option${active ? ' is-active' : ''}${idx === projectAnchorFocusIdx ? ' is-focused' : ''}`;
      row.dataset.id = project.id;

      const pick = document.createElement('button');
      pick.type = 'button';
      pick.className = 'project-anchor-pick';
      pick.setAttribute('role', 'option');
      pick.setAttribute('aria-selected', String(active));

      const markWrap = document.createElement('span');
      markWrap.className = 'project-anchor-opt-mark';
      markWrap.style.setProperty('--hue', projectHue(project.id));
      markWrap.append(projectMark(project));

      const text = document.createElement('span');
      text.className = 'project-anchor-opt-text';
      const title = document.createElement('span');
      title.className = 'project-anchor-opt-name';
      title.textContent = project.name;
      const sub = document.createElement('span');
      sub.className = 'project-anchor-opt-sub';
      if (stats.waiting) { sub.classList.add('is-waiting'); sub.textContent = 'Needs input'; }
      else if (stats.running) { sub.classList.add('is-running'); sub.textContent = 'Running'; }
      else if (active) { sub.textContent = project.root ? 'Current project' : 'Current · Planning'; }
      else if (stats.count) { sub.textContent = `${stats.count} chat${stats.count === 1 ? '' : 's'}`; }
      else { sub.textContent = project.root ? 'Ready' : 'Planning'; }
      text.append(title, sub);

      pick.append(markWrap, text);
      if (active) {
        const chk = document.createElement('span');
        chk.className = 'project-anchor-check';
        chk.innerHTML = ANCHOR_CHECK_SVG;
        pick.append(chk);
      }
      pick.addEventListener('click', () => switchProjectFromAnchor(project));
      pick.addEventListener('mouseenter', () => {
        if (projectAnchorFocusIdx === idx) return;
        projectAnchorFocusIdx = idx;
        for (const el of projectAnchorList.children) el.classList.toggle('is-focused', el === row);
      });

      row.append(pick);
      return row;
    });
    projectAnchorList.replaceChildren(...nodes);
  }

  function openProjectAnchorMenu() {
    if (!projectAnchorMenu.isConnected) return;
    if (!projectAnchorMenu.hidden) { closeProjectAnchorMenu({ returnFocus: true }); return; }
    projectAnchorInput.value = '';
    projectAnchorFocusIdx = 0;
    renderProjectAnchorMenu();
    projectAnchorMenu.hidden = false;
    projectAnchorBtn.setAttribute('aria-expanded', 'true');
    projectAnchor.classList.add('is-open');
    requestAnimationFrame(() => projectAnchorInput.focus());
  }

  function renderProjectAnchor(project, required = false) {
    if (!projectAnchor.isConnected) return;
    projectAnchor.hidden = false;
    projectAnchorBtn.classList.toggle('is-needs-project', Boolean(required && !project));
    projectAnchorName.textContent = project?.name || 'Choose project';
    projectAnchorMark.replaceChildren();
    if (project) {
      projectAnchorMark.style.setProperty('--hue', projectHue(project.id));
      projectAnchorMark.classList.remove('is-empty');
      projectAnchorMark.append(projectMark(project));
      projectAnchorBtn.title = `${project.name}${project.root ? `\n${project.root}` : '\nPlanning project'} — click to switch project`;
      projectAnchorBtn.setAttribute('aria-label', `Current project: ${project.name}. Click to switch project.`);
    } else {
      projectAnchorMark.style.removeProperty('--hue');
      projectAnchorMark.classList.add('is-empty');
      projectAnchorMark.innerHTML = PROJECT_FOLDER_SVG;
      projectAnchorBtn.title = 'Choose a project for this chat';
      projectAnchorBtn.setAttribute('aria-label', 'Choose a project for this chat');
    }
    const nextId = project?.id || null;
    if (projectAnchorLastId && nextId && projectAnchorLastId !== nextId) {
      projectAnchorBtn.classList.remove('is-switched');
      void projectAnchorBtn.offsetWidth;
      projectAnchorBtn.classList.add('is-switched');
    }
    projectAnchorLastId = nextId;
    if (!projectAnchorMenu.hidden) renderProjectAnchorMenu();
  }

  function syncProjectAnchorWorktree(info) {
    if (!projectAnchorWt.isConnected) return;
    projectAnchorWt.hidden = !info;
    if (!info) return;
    const label = info.branch.replace(/^clanker\//, '');
    projectAnchorWt.querySelector('.project-anchor-wt-label').textContent = info.missing ? 'worktree missing' : `${label}${info.dirty ? ` · ${info.dirty}` : ''}`;
    projectAnchorWt.classList.toggle('is-dirty', info.dirty > 0);
    projectAnchorWt.classList.toggle('is-missing', Boolean(info.missing));
    projectAnchorWt.title = worktreeChip.title;
  }

  projectAnchorBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    openProjectAnchorMenu();
  });
  projectAnchorWt.addEventListener('click', (e) => {
    e.stopPropagation();
    closeProjectAnchorMenu();
    vscode.postMessage({ type: 'worktreeMenu' });
  });
  projectAnchorInput.addEventListener('input', () => {
    projectAnchorFocusIdx = 0;
    renderProjectAnchorMenu();
  });
  projectAnchorMenu.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeProjectAnchorMenu({ returnFocus: true });
      return;
    }
    const entries = sortedAnchorProjects();
    if (!entries.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      projectAnchorFocusIdx = (projectAnchorFocusIdx + 1) % entries.length;
      renderProjectAnchorMenu();
      projectAnchorList.children[projectAnchorFocusIdx]?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      projectAnchorFocusIdx = (projectAnchorFocusIdx - 1 + entries.length) % entries.length;
      renderProjectAnchorMenu();
      projectAnchorList.children[projectAnchorFocusIdx]?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter' && document.activeElement === projectAnchorInput) {
      e.preventDefault();
      switchProjectFromAnchor(entries[projectAnchorFocusIdx]?.project);
    }
  });
  projectAnchorMenu.querySelector('.project-anchor-foot').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    closeProjectAnchorMenu();
    if (action === 'add') vscode.postMessage({ type: 'addProject' });
    else if (action === 'explorer') vscode.postMessage({ type: 'openProjectExplorer', projectId: railActiveProject });
    else if (action === 'all' && projectModal) { renderProjectGallery(); toggleModal(projectModal); }
  });
  document.addEventListener('pointerdown', (e) => {
    if (projectAnchorMenu.hidden) return;
    if (projectAnchor.contains(e.target) || projectAnchorMenu.contains(e.target)) return;
    closeProjectAnchorMenu();
  }, true);
  function attachRailLabel(item, tile, label) {
    label.setAttribute('aria-hidden', 'true');
    label.title = label.textContent;
    label.addEventListener('click', () => tile.click());
    item.append(label);
  }
  function projectFolderMiniGrid(members) {
    if (!members.length) {
      const icon = document.createElement('span');
      icon.className = 'project-folder-empty-mark';
      icon.setAttribute('aria-hidden', 'true');
      icon.innerHTML = PROJECT_FOLDER_SVG;
      return icon;
    }
    const grid = document.createElement('span');
    grid.className = 'project-folder-grid';
    grid.setAttribute('aria-hidden', 'true');
    for (const member of members.slice(0, 4)) {
      const cell = document.createElement('span');
      cell.className = 'project-folder-cell';
      cell.style.setProperty('--hue', projectHue(member.id));
      cell.append(projectMark(member));
      grid.append(cell);
    }
    return grid;
  }
  // Exposed for Manage Chats and cross-project hover previews.
  let railMarks = '';
  window.railProjectsReady = () => railProjectsLoaded;
  window.railProjectMark = (id) => {
    const project = railProjects.find((item) => item.id === id);
    if (!project) return null;
    const icon = document.createElement('span');
    icon.className = 'history-project-icon'; icon.style.setProperty('--hue', projectHue(id));
    icon.append(projectMark(project));
    return icon;
  };
  const openManageChatsForProject = (projectId) => {
    if (typeof historyFilter !== 'undefined') {
      historyFilter.projects.clear();
      historyFilter.projects.add(projectId === '__unassigned__' ? '' : projectId);
      renderFilterPanel?.();
    }
    if (historyModal.el.hidden) toggleModal(historyModal);
    else renderHistory(historySessions);
    vscode.postMessage({ type: 'requestHistory' });
  };
  // The card's width comes from its name & meta. Set before hover so the width transition stays stable.
  const sizePeek = (item) => {
    const label = item.querySelector('.project-peek-title');
    const sub = item.querySelector('.project-peek-sub');
    const textW = Math.max(label ? label.scrollWidth : 0, sub ? sub.scrollWidth : 0);
    if (textW) item.style.setProperty('--peek-w', `${Math.min(280, Math.max(168, textW + 18 + 34 + 44 + 8))}px`);
  };
  const clearRailDropTargets = () => {
    projectList.querySelectorAll('.is-drop-target').forEach((el) => el.classList.remove('is-drop-target'));
    projectList.classList.remove('is-ungroup-drop');
  };
  const setRailDragging = (active) => {
    const railEl = document.querySelector('.rail');
    if (railEl) railEl.classList.toggle('is-dragging', active);
    if (!active) {
      railDraggingProjectId = null;
      railDraggingFromFolderId = null;
      railDraggingFolderId = null;
      clearRailDropTargets();
    }
  };
  const requestCreateFolderWithProjects = (projectIds, defaultName = 'New folder', parentId = null) => {
    railPendingRenameFolderIds = new Set(railProjectFolders.map((f) => f.id));
    vscode.postMessage({ type: 'createProjectFolder', name: defaultName, projectIds, ...(parentId ? { parentId } : {}) });
  };
  function buildProjectContextEntries(project, { active, startRename, inFolder } = {}) {
    const pinned = railPinnedProjects.includes(project.id);
    const pinFull = !pinned && railPinnedProjects.length >= 2;
    const entries = [
      { icon: PLUS_SVG, text: 'New chat', action: 'newChatInProject', run: () => { if (editingQueue) finishQueueEdit(); vscode.postMessage({ type: 'newChat', projectId: project.id }); } },
    ];
    if (inFolder) {
      entries.push({ icon: PROJECT_FOLDER_SVG, text: `Remove from ${inFolder.name}`, action: 'removeFromFolder', run: () => vscode.postMessage({ type: 'setProjectFolder', projectId: project.id, folderId: null }) });
    }
    for (const folder of railProjectFolders) {
      if (inFolder && folder.id === inFolder.id) continue;
      entries.push({ icon: PROJECT_FOLDER_SVG, text: `Move to ${folderPathLabel(folder)}`, action: 'moveToFolder', run: () => vscode.postMessage({ type: 'setProjectFolder', projectId: project.id, folderId: folder.id }) });
    }
    entries.push({
      icon: PROJECT_FOLDER_SVG,
      text: 'New folder with project…',
      action: 'newFolderWithProject',
      run: () => requestCreateFolderWithProjects([project.id], `${project.name} group`),
    });
    if (startRename) entries.push({ icon: PENCIL_SVG, text: 'Rename', action: 'renameProject', run: () => startRename() });
    entries.push({ icon: PIN_SVG, text: pinned ? 'Unpin' : 'Pin', action: 'pinProject', disabled: pinFull, hint: pinFull ? '2/2' : '', run: () => vscode.postMessage({ type: 'pinProject', projectId: project.id, pinned: !pinned }) });
    if (project.root) {
      entries.push({ icon: FOLDER_ICON, text: 'Open in Explorer', action: 'openProjectExplorer', run: () => vscode.postMessage({ type: 'openProjectExplorer', projectId: project.id }) });
      entries.push({ icon: FOLDER_ICON, text: window.FILE_MANAGER_LABEL || 'Reveal in File Manager', action: 'revealProject', run: () => vscode.postMessage({ type: 'revealFile', path: project.root }) });
    }
    if (!active) {
      entries.push({ icon: TRASH_SVG, text: 'Remove', action: 'removeProject', danger: true, run: () => vscode.postMessage({ type: 'removeProject', projectId: project.id }) });
    }
    return entries;
  }

  function renderProjectList() {
    if (!railProjectsLoaded) return;
    if (projectEditing || window.railChatRenderer?.isRenaming?.()) return;
    const before = new Map();
    for (const el of projectList.querySelectorAll('.history-item[data-id], .project-item[data-id], .project-item[data-folder-id]')) {
      const key = el.dataset.folderId ? `f:${el.dataset.folderId}` : el.classList.contains('project-item') ? `p:${el.dataset.id}` : `c:${el.dataset.id}`;
      before.set(key, el.getBoundingClientRect().top);
    }
    const now = Date.now();
    const isRecent = (session) => Number(session.recentUntil) > now;
    const chat = railSessions.find((session) => session.id === railChatId);
    const touched = new Set(chat?.touchedProjectIds || []);
    const target = busy ? railWorking || railActiveProject : null;
    const projectById = new Map(railProjects.map((project) => [project.id, project]));
    const sortSessions = (list) => {
      const pinned = list.filter((s) => s.pinned).sort((a, b) => a.pinOrder - b.pinOrder);
      const rest = list.filter((s) => !s.pinned);
      const rank = (s) => (s.selected ? 0 : (s.state === 'waiting' || s.state === 'running' || isRecent(s)) ? 1 : 2);
      rest.sort((a, b) => (rank(a) - rank(b)) || ((Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0)));
      return [...pinned, ...rest];
    };
    const chatsByProject = new Map();
    const unassignedChats = [];
    for (const session of railSessions) {
      if (session.projectId && projectById.has(session.projectId)) {
        const list = chatsByProject.get(session.projectId) || [];
        list.push(session);
        chatsByProject.set(session.projectId, list);
      } else {
        unassignedChats.push(session);
      }
    }
    const statsFor = (projectId, sessions) => {
      const sorted = sortSessions(sessions);
      const waiting = sorted.some((s) => s.state === 'waiting');
      const runningSession = sorted.find((s) => s.state === 'running');
      const running = Boolean(runningSession);
      const recent = sorted.some((s) => isRecent(s));
      const latestAt = sorted.reduce((best, s) => Math.max(best, Date.parse(s.updatedAt) || 0), 0);
      const lead = sorted.find((s) => s.state === 'waiting') || runningSession || sorted.find((s) => s.selected) || sorted[0];
      const latestAgent = lead?.latestAgent || (lead?.models || []).at(-1) || null;
      return { sessions: sorted, waiting, running, recent, latestAt, latestAgent, active: projectId === railActiveProject };
    };
    const projectStats = new Map(railProjects.map((p) => [p.id, statsFor(p.id, chatsByProject.get(p.id) || [])]));
    const unassignedStats = statsFor('__unassigned__', unassignedChats);

    for (const id of [...railExpandedFolderIds]) if (!folderById(id)) railExpandedFolderIds.delete(id);
    for (const id of [...railExpandedProjectIds]) {
      if (id === '__unassigned__') {
        if (!unassignedStats.sessions.length) railExpandedProjectIds.delete(id);
      } else if (!projectById.has(id)) {
        railExpandedProjectIds.delete(id);
      }
    }

    // Partition projects into foldered and standalone entries. Folders form a tree: each entry carries its subfolders and rolls
    // the state of every project below it (at any depth) up into the folder's own tile.
    const folderOfProject = new Map();
    const projectsOf = (folder) => (folder.projectIds || []).map((id) => projectById.get(id)).filter(Boolean);
    const childFoldersOf = (parentId) => railProjectFolders.filter((folder) => (folder.parentId || null) === parentId);
    for (const folder of railProjectFolders) for (const m of projectsOf(folder)) folderOfProject.set(m.id, folder);
    const buildFolderEntry = (folder) => {
      const members = projectsOf(folder);
      const subEntries = childFoldersOf(folder.id).map(buildFolderEntry);
      const allMembers = [...members, ...subEntries.flatMap((sub) => sub.allMembers)];
      const subCount = subEntries.reduce((n, sub) => n + 1 + sub.subCount, 0);
      let waiting = false, running = false, recent = false, active = false, working = false, latestAt = Date.parse(folder.updatedAt) || 0, totalChats = 0, latestAgent = null;
      for (const m of allMembers) {
        const st = projectStats.get(m.id);
        if (st.waiting) waiting = true;
        if (st.running) { running = true; if (!latestAgent) latestAgent = st.latestAgent; }
        if (st.recent) recent = true;
        if (st.active) active = true;
        if (m.id === target) working = true;
        if (st.latestAt > latestAt) { latestAt = st.latestAt; if (!running && st.latestAgent) latestAgent = st.latestAgent; }
        totalChats += st.sessions.length;
      }
      return { kind: 'folder', id: folder.id, folder, members, subEntries, allMembers, subCount, pinned: Boolean(folder.pinned), pinnedAt: folder.pinnedAt ?? 0, active, waiting, running, recent, working, latestAt, totalChats, latestAgent };
    };
    const folderEntries = [];
    for (const folder of childFoldersOf(null)) {
      const entry = buildFolderEntry(folder);
      if (!entry.allMembers.length && !entry.subEntries.length && !folder.pinned && !railExpandedFolderIds.has(folder.id)) continue;
      folderEntries.push(entry);
    }
    const standaloneEntries = railProjects.filter((p) => !folderOfProject.has(p.id)).map((project) => {
      const st = projectStats.get(project.id);
      const pinIndex = railPinnedProjects.indexOf(project.id);
      return { kind: 'project', id: project.id, project, stats: st, pinned: pinIndex >= 0, pinIndex, active: st.active, waiting: st.waiting, running: st.running, recent: st.recent, working: project.id === target, latestAt: st.latestAt };
    });

    const pinnedEntries = [
      ...folderEntries.filter((e) => e.pinned).sort((a, b) => a.pinnedAt - b.pinnedAt),
      ...standaloneEntries.filter((e) => e.pinned).sort((a, b) => a.pinIndex - b.pinIndex),
    ];
    const unpinnedEntries = [...folderEntries.filter((e) => !e.pinned), ...standaloneEntries.filter((e) => !e.pinned)].sort((a, b) => {
      const rank = (e) => (e.active ? 0 : (e.waiting || e.running || e.working) ? 1 : 2);
      return (rank(a) - rank(b)) || (b.latestAt - a.latestAt);
    });
    const allTopEntries = [...pinnedEntries, ...unpinnedEntries];
    const topLimit = window.RAIL_LIMITS?.projects || Infinity;
    // Expanded state never overrides the rail project limit; otherwise every visited project would accumulate forever.
    const mustKeep = (e) => e.pinned || e.active || e.waiting || e.running || e.working;
    const mandatory = allTopEntries.filter(mustKeep);
    const visibleSet = new Set(mandatory);
    for (const entry of allTopEntries) {
      if (visibleSet.size >= Math.max(topLimit, mandatory.length)) break;
      visibleSet.add(entry);
    }
    const visibleTop = allTopEntries.filter((e) => visibleSet.has(e));
    const visibleProjectIds = new Set();
    for (const entry of visibleTop) {
      if (entry.kind === 'project') visibleProjectIds.add(entry.id);
      else for (const m of entry.allMembers) visibleProjectIds.add(m.id);
    }
    let prunedExpansion = false;
    for (const id of [...railExpandedProjectIds]) {
      if (id !== '__unassigned__' && !visibleProjectIds.has(id)) {
        railExpandedProjectIds.delete(id);
        prunedExpansion = true;
      }
    }
    if (prunedExpansion) saveRailTreeState();

    const chatLimit = window.RAIL_LIMITS?.chats || Infinity;
    const renderChatsTray = (parentId, parentName, sessions, { allowNewChat = true } = {}) => {
      const tray = document.createElement('div');
      tray.className = `project-chats-tray${!railWasExpandedProjects.has(parentId) ? ' is-opening' : ''}`;
      tray.setAttribute('role', 'group');
      tray.setAttribute('aria-label', `${parentName} chats`);
      const mustShow = sessions.filter((s) => s.pinned || s.selected || s.state === 'waiting' || s.state === 'running');
      const limit = Math.max(chatLimit, mustShow.length);
      const shown = [];
      const shownIds = new Set();
      for (const s of sessions) {
        if (shown.length < limit || s.pinned || s.selected || s.state === 'waiting' || s.state === 'running') {
          if (!shownIds.has(s.id)) { shownIds.add(s.id); shown.push(s); }
        }
      }
      const chatRenderer = window.railChatRenderer;
      if (chatRenderer && shown.length) {
        const spine = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        spine.setAttribute('class', 'project-spine-svg');
        spine.setAttribute('aria-hidden', 'true');
        spine.setAttribute('width', '14');
        spine.setAttribute('height', '0');
        spine.setAttribute('viewBox', '0 0 14 0');
        spine.setAttribute('fill', 'none');
        spine.innerHTML = '<g class="project-spine-group"><path class="project-spine-path"/></g>';
        tray.append(spine);
        for (const session of shown) {
          tray.append(chatRenderer.renderChatItem(session, isRecent, { parentProjectId: parentId }));
        }
      }
      tray.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          railExpandedProjectIds.delete(parentId);
          railUserCollapsedProjects.add(parentId);
          saveRailTreeState();
          renderProjectList();
          projectList.querySelector(`.project-item[data-id="${CSS.escape(parentId)}"] .project-tile`)?.focus();
        }
      });
      return tray;
    };

    const renderProjectBranch = (project, { inFolder = null, depth = 0 } = {}) => {
      const st = projectStats.get(project.id);
      const expanded = railExpandedProjectIds.has(project.id);
      const active = project.id === railActiveProject;
      const branch = document.createElement('div');
      branch.className = `project-branch${expanded ? ' is-expanded' : ''}`;
      branch.dataset.id = project.id;
      branch.style.setProperty('--hue', projectHue(project.id));

      const item = document.createElement('div');
      item.className = `project-item${expanded ? ' is-expanded' : ''}${st.waiting && !expanded ? ' is-waiting' : ''}`;
      item.setAttribute('role', 'treeitem');
      item.setAttribute('aria-expanded', String(expanded));
      item.setAttribute('aria-level', String(depth + 1));
      item.dataset.depth = String(depth);
      item.dataset.id = project.id;
      if (st.latestAgent) item.dataset.agent = st.latestAgent;
      item.style.setProperty('--hue', projectHue(project.id));
      item.draggable = true;

      const tile = document.createElement('button');
      tile.type = 'button'; tile.className = 'project-tile';
      tile.classList.toggle('is-active', active);
      tile.classList.toggle('is-expanded', expanded);
      tile.classList.toggle('is-touched', !active && touched.has(project.id));
      tile.classList.toggle('is-working', project.id === target);
      tile.classList.toggle('is-waiting', !expanded && st.waiting);
      tile.classList.toggle('is-recent', !expanded && !active && !st.waiting && st.recent);
      const countText = st.sessions.length ? `${st.sessions.length} chat${st.sessions.length === 1 ? '' : 's'}` : 'No chats yet';
      const liveText = st.waiting ? ' · Needs input' : st.running ? ' · Running' : '';
      tile.title = `${project.name} · ${countText}${liveText}${project.root ? `\n${project.root}` : '\nPlanning project'}`;
      tile.setAttribute('aria-label', `${project.name} · ${countText}${active ? ' (current project)' : ''}${liveText}`);
      tile.setAttribute('aria-expanded', String(expanded));
      if (active) tile.setAttribute('aria-current', 'true');

      const toggleProject = () => {
        if (item.classList.contains('is-editing')) return;
        if (expanded) {
          railExpandedProjectIds.delete(project.id);
          railUserCollapsedProjects.add(project.id);
        } else {
          railExpandedProjectIds.add(project.id);
          railUserCollapsedProjects.delete(project.id);
          if (inFolder) expandFolderChain(inFolder.id);
        }
        const hadFocus = document.activeElement === tile;
        saveRailTreeState();
        renderProjectList();
        if (hadFocus) projectList.querySelector(`.project-item[data-id="${CSS.escape(project.id)}"] > .project-tile`)?.focus();
      };
      tile.addEventListener('click', toggleProject);
      tile.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowRight' && !expanded) { e.preventDefault(); toggleProject(); return; }
        if ((e.key === 'Escape' || e.key === 'ArrowLeft') && expanded) {
          e.preventDefault(); e.stopPropagation();
          railExpandedProjectIds.delete(project.id); railUserCollapsedProjects.add(project.id);
          saveRailTreeState(); renderProjectList();
          projectList.querySelector(`.project-item[data-id="${CSS.escape(project.id)}"] .project-tile`)?.focus();
        }
      });
      tile.append(projectMark(project));
      const wideInfo = document.createElement('span');
      wideInfo.className = 'project-wide-info';
      const wideName = document.createElement('span');
      wideName.className = 'project-wide-name';
      wideName.textContent = project.name;
      wideInfo.append(wideName);
      attachRailLabel(item, tile, wideInfo);

      const peek = document.createElement('div');
      peek.className = 'project-peek'; peek.setAttribute('aria-hidden', 'true');
      for (const state of ['is-active', 'is-touched', 'is-working', 'is-waiting']) peek.classList.toggle(state, tile.classList.contains(state));
      const clipId = `project-peek-${++projectPeekCount}`;
      peek.innerHTML = `<svg class="project-peek-shape"><defs><clipPath id="${clipId}"><path/></clipPath></defs><g clip-path="url(#${clipId})"><path class="project-peek-fill"/><path class="project-peek-rim"/></g></svg><div class="project-peek-text"><span class="project-peek-title"></span><span class="project-peek-sub"></span></div><span class="project-peek-mark"></span>`;
      const label = peek.querySelector('.project-peek-title');
      label.textContent = project.name;
      peek.querySelector('.project-peek-sub').textContent = `${countText}${liveText}`;
      peek.querySelector('.project-peek-mark').append(projectMark(project));
      peek.addEventListener('click', toggleProject);
      projectPeekShapes.observe(peek);
      item.addEventListener('mouseenter', () => { if (!item.classList.contains('is-editing')) sizePeek(item); });

      const startRename = (event) => {
        event?.stopPropagation?.();
        const input = document.createElement('input');
        input.className = 'project-rename'; input.value = project.name; input.maxLength = 120; input.spellcheck = false;
        input.setAttribute('aria-label', 'Project name');
        let done = false;
        const finish = (save) => {
          if (done) return; done = true;
          projectEditing = false; item.classList.remove('is-editing');
          const name = input.value.trim();
          if (save && name && name !== project.name) vscode.postMessage({ type: 'renameProject', projectId: project.id, name });
          renderProjectList();
        };
        input.addEventListener('keydown', (key) => { if (key.key === 'Enter') finish(true); else if (key.key === 'Escape') finish(false); key.stopPropagation(); });
        input.addEventListener('blur', () => finish(true));
        input.addEventListener('click', (click) => click.stopPropagation());
        projectEditing = true; item.classList.add('is-editing'); item.style.setProperty('--peek-w', '260px');
        label.replaceChildren(input); input.focus(); input.select();
      };

      item.addEventListener('contextmenu', (event) => {
        if (event.target?.tagName === 'INPUT') return;
        event.preventDefault(); event.stopPropagation();
        showContextMenu(event.clientX, event.clientY, `Actions for ${project.name}`, buildProjectContextEntries(project, { active, startRename, inFolder }));
      });

      // Drag-and-drop: drag project onto another standalone project to bundle, onto a folder to add, or out to ungroup.
      item.addEventListener('dragstart', (event) => {
        if (projectEditing) { event.preventDefault(); return; }
        railDraggingProjectId = project.id;
        railDraggingFromFolderId = inFolder?.id || null;
        event.dataTransfer?.setData('text/x-clanker-project', project.id);
        if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
        item.classList.add('is-drag-source');
        setRailDragging(true);
      });
      item.addEventListener('dragend', () => {
        item.classList.remove('is-drag-source');
        setRailDragging(false);
      });
      item.addEventListener('dragover', (event) => {
        if (!railDraggingProjectId || railDraggingProjectId === project.id) return;
        if (inFolder) return; // dropping inside a folder is handled by the folder group itself
        event.preventDefault(); event.stopPropagation();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
        clearRailDropTargets();
        item.classList.add('is-drop-target');
      });
      item.addEventListener('drop', (event) => {
        if (!railDraggingProjectId || railDraggingProjectId === project.id || inFolder) return;
        event.preventDefault(); event.stopPropagation();
        const sourceId = railDraggingProjectId;
        setRailDragging(false);
        requestCreateFolderWithProjects([project.id, sourceId], 'New folder');
      });

      item.append(tile, peek);
      if (railPinnedProjects.includes(project.id) && !inFolder) {
        const pin = document.createElement('span');
        pin.className = 'history-pin project-pin-badge';
        pin.setAttribute('aria-hidden', 'true');
        pin.innerHTML = PIN_SVG;
        item.append(pin);
      }
      if (!expanded && st.running) {
        const orb = document.createElement('span');
        orb.className = 'pending-orb history-spinner';
        orb.setAttribute('aria-hidden', 'true');
        item.append(orb);
      }
      branch.append(item);
      if (expanded) branch.append(renderChatsTray(project.id, project.name, st.sessions, { allowNewChat: true }));
      return branch;
    };

    const renderFolderBranch = (entry, depth = 0) => {
      const { folder, members, subEntries, allMembers } = entry;
      const expanded = railExpandedFolderIds.has(folder.id);
      const group = document.createElement('div');
      group.className = `project-folder-group${expanded ? ' is-expanded' : ''}${depth ? ' is-nested' : ''}`;
      group.dataset.folderId = folder.id;
      group.dataset.depth = String(depth);

      const item = document.createElement('div');
      item.className = `project-item is-folder-item${expanded ? ' is-expanded' : ''}${entry.waiting && !expanded ? ' is-waiting' : ''}`;
      item.setAttribute('role', 'treeitem');
      item.setAttribute('aria-expanded', String(expanded));
      item.setAttribute('aria-level', String(depth + 1));
      item.dataset.folderId = folder.id;
      item.dataset.depth = String(depth);
      item.draggable = true;
      if (entry.latestAgent) item.dataset.agent = entry.latestAgent;

      const tile = document.createElement('button');
      tile.type = 'button'; tile.className = `project-tile is-folder-tile${expanded ? ' is-expanded' : ''}`;
      tile.classList.toggle('is-active', !expanded && entry.active);
      tile.classList.toggle('is-working', !expanded && entry.working);
      tile.classList.toggle('is-waiting', !expanded && entry.waiting);
      tile.classList.toggle('is-recent', !expanded && !entry.active && !entry.waiting && entry.recent);
      const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
      const contentsText = [entry.subCount ? plural(entry.subCount, 'folder') : '', allMembers.length || !entry.subCount ? plural(allMembers.length, 'project') : ''].filter(Boolean).join(' · ');
      const metaText = `${contentsText}${entry.totalChats ? ` · ${plural(entry.totalChats, 'chat')}` : ''}${entry.waiting ? ' · Needs input' : entry.running ? ' · Running' : ''}`;
      tile.title = `${folderPathLabel(folder)} · ${metaText}`;
      tile.setAttribute('aria-label', `Folder: ${folder.name} · ${metaText}`);
      tile.setAttribute('aria-expanded', String(expanded));
      if (expanded) {
        const openMark = document.createElement('span');
        openMark.className = 'project-folder-open-mark';
        openMark.innerHTML = PROJECT_FOLDER_OPEN_SVG + PROJECT_FOLDER_SVG; // slim rail: the close caret; wide rail: a folder (the chevron already says "open")
        tile.append(openMark);
      } else {
        tile.append(projectFolderMiniGrid(allMembers));
      }
      const folderWide = document.createElement('span');
      folderWide.className = 'project-wide-info';
      const folderWideName = document.createElement('span');
      folderWideName.className = 'project-wide-name';
      folderWideName.textContent = folder.name;
      folderWide.append(folderWideName);
      attachRailLabel(item, tile, folderWide);

      const setFolderOpen = (open) => {
        if (item.classList.contains('is-editing') || open === expanded) return;
        if (open) railExpandedFolderIds.add(folder.id); else railExpandedFolderIds.delete(folder.id);
        saveRailTreeState();
        renderProjectList();
        projectList.querySelector(`.project-item[data-folder-id="${CSS.escape(folder.id)}"] .project-tile`)?.focus();
      };
      const toggleFolder = () => setFolderOpen(!expanded);
      tile.addEventListener('click', toggleFolder);
      // Explorer keys: right opens, left closes (or steps up to the parent folder), Escape closes.
      tile.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowRight' && !expanded) { e.preventDefault(); e.stopPropagation(); setFolderOpen(true); }
        else if (e.key === 'ArrowLeft') {
          e.preventDefault(); e.stopPropagation();
          if (expanded) setFolderOpen(false);
          else if (folder.parentId) projectList.querySelector(`.project-item[data-folder-id="${CSS.escape(folder.parentId)}"] .project-tile`)?.focus();
        } else if (e.key === 'Escape' && expanded) { e.preventDefault(); e.stopPropagation(); setFolderOpen(false); }
      });

      const folderLabel = document.createElement('span');
      folderLabel.className = 'project-folder-label';
      folderLabel.textContent = folder.name;

      const peek = document.createElement('div');
      peek.className = `project-peek is-folder-peek${!expanded && entry.active ? ' is-active' : ''}${!expanded && entry.waiting ? ' is-waiting' : ''}`;
      peek.setAttribute('aria-hidden', 'true');
      const clipId = `project-peek-${++projectPeekCount}`;
      peek.innerHTML = `<svg class="project-peek-shape"><defs><clipPath id="${clipId}"><path/></clipPath></defs><g clip-path="url(#${clipId})"><path class="project-peek-fill"/><path class="project-peek-rim"/></g></svg><div class="project-peek-text"><span class="project-peek-title"></span><span class="project-peek-sub"></span></div><span class="project-peek-mark"></span>`;
      const peekTitle = peek.querySelector('.project-peek-title');
      peekTitle.textContent = folder.name;
      peek.querySelector('.project-peek-sub').textContent = metaText;
      const peekMark = peek.querySelector('.project-peek-mark');
      if (expanded) {
        const openMark = document.createElement('span');
        openMark.className = 'project-folder-open-mark';
        openMark.innerHTML = PROJECT_FOLDER_OPEN_SVG;
        peekMark.append(openMark);
      } else {
        peekMark.append(projectFolderMiniGrid(allMembers));
      }
      peek.addEventListener('click', toggleFolder);
      projectPeekShapes.observe(peek);
      item.addEventListener('mouseenter', () => { if (!item.classList.contains('is-editing')) sizePeek(item); });

      const startFolderRename = (event) => {
        event?.stopPropagation?.();
        const input = document.createElement('input');
        input.className = 'project-rename'; input.value = folder.name; input.maxLength = 60; input.spellcheck = false;
        input.setAttribute('aria-label', 'Folder name');
        let done = false;
        const finish = (save) => {
          if (done) return; done = true;
          projectEditing = false; item.classList.remove('is-editing');
          const next = input.value.trim();
          if (save && next && next !== folder.name) vscode.postMessage({ type: 'renameProjectFolder', id: folder.id, name: next });
          renderProjectList();
        };
        input.addEventListener('keydown', (key) => { if (key.key === 'Enter') finish(true); else if (key.key === 'Escape') finish(false); key.stopPropagation(); });
        input.addEventListener('blur', () => finish(true));
        input.addEventListener('click', (click) => click.stopPropagation());
        projectEditing = true; item.classList.add('is-editing'); item.style.setProperty('--peek-w', '250px');
        peekTitle.replaceChildren(input); input.focus(); input.select();
      };
      item._startFolderRename = startFolderRename;

      item.addEventListener('contextmenu', (event) => {
        if (event.target?.tagName === 'INPUT') return;
        event.preventDefault(); event.stopPropagation();
        const entries = [
          { icon: PROJECT_FOLDER_SVG, text: 'New subfolder', action: 'newSubfolder', disabled: folderDepthOf(folder.id) >= FOLDER_MAX_DEPTH, run: () => { expandFolderChain(folder.id); saveRailTreeState(); requestCreateFolderWithProjects([], 'New folder', folder.id); } },
          { icon: PENCIL_SVG, text: 'Rename folder', action: 'renameProjectFolder', run: startFolderRename },
        ];
        if (!folder.parentId) entries.push({ icon: PIN_SVG, text: folder.pinned ? 'Unpin folder' : 'Pin folder', action: 'pinProjectFolder', run: () => vscode.postMessage({ type: 'pinProjectFolder', id: folder.id, pinned: !folder.pinned }) });
        if (folder.parentId) entries.push({ icon: PROJECT_FOLDER_SVG, text: 'Move out to top level', action: 'moveFolderTop', run: () => vscode.postMessage({ type: 'setProjectFolderParent', id: folder.id, parentId: null }) });
        for (const target of railProjectFolders) {
          if (target.id === folder.parentId || !canMoveFolderTo(folder.id, target.id)) continue;
          entries.push({ icon: PROJECT_FOLDER_SVG, text: `Move into ${folderPathLabel(target)}`, action: 'moveFolderInto', run: () => { expandFolderChain(target.id); saveRailTreeState(); vscode.postMessage({ type: 'setProjectFolderParent', id: folder.id, parentId: target.id }); } });
        }
        entries.push(
          { icon: PROJECT_FOLDER_SVG, text: 'Manage projects…', action: 'manageFolderProjects', run: () => { projectGalleryEditFolderId = folder.id; renderProjectGallery(); if (projectModal.el.hidden) toggleModal(projectModal); } },
          { icon: TRASH_SVG, text: 'Ungroup folder', action: 'deleteProjectFolder', danger: true, run: () => { railExpandedFolderIds.delete(folder.id); vscode.postMessage({ type: 'deleteProjectFolder', id: folder.id }); } },
        );
        showContextMenu(event.clientX, event.clientY, `Actions for ${folder.name}`, entries);
      });

      // Folders are draggable too: drop one onto another folder to nest it, or onto the empty rail to move it back to the top.
      item.addEventListener('dragstart', (event) => {
        if (projectEditing) { event.preventDefault(); return; }
        railDraggingFolderId = folder.id;
        event.dataTransfer?.setData('text/x-clanker-project-folder', folder.id);
        if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
        item.classList.add('is-drag-source');
        setRailDragging(true);
      });
      item.addEventListener('dragend', () => {
        item.classList.remove('is-drag-source');
        setRailDragging(false);
      });
      // Drop a project, or another folder, onto this folder group to put it inside. The innermost group under the pointer wins.
      const acceptsDrop = () => {
        if (railDraggingFolderId) return railDraggingFolderId !== folder.id && folder.id !== folderById(railDraggingFolderId)?.parentId && canMoveFolderTo(railDraggingFolderId, folder.id);
        return Boolean(railDraggingProjectId) && railDraggingFromFolderId !== folder.id;
      };
      group.addEventListener('dragover', (event) => {
        if (!acceptsDrop()) return;
        event.preventDefault(); event.stopPropagation();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
        clearRailDropTargets();
        group.classList.add('is-drop-target');
      });
      group.addEventListener('drop', (event) => {
        if (!acceptsDrop()) return;
        event.preventDefault(); event.stopPropagation();
        const movingFolder = railDraggingFolderId, sourceId = railDraggingProjectId;
        setRailDragging(false);
        expandFolderChain(folder.id);
        saveRailTreeState();
        if (movingFolder) vscode.postMessage({ type: 'setProjectFolderParent', id: movingFolder, parentId: folder.id });
        else vscode.postMessage({ type: 'setProjectFolder', projectId: sourceId, folderId: folder.id });
      });

      item.append(tile, peek);
      if (folder.pinned && !folder.parentId) {
        const pin = document.createElement('span');
        pin.className = 'history-pin project-pin-badge';
        pin.setAttribute('aria-hidden', 'true');
        pin.innerHTML = PIN_SVG;
        item.append(pin);
      }
      if (!expanded && entry.running) {
        const orb = document.createElement('span');
        orb.className = 'pending-orb history-spinner';
        orb.setAttribute('aria-hidden', 'true');
        item.append(orb);
      }
      group.append(item, folderLabel);
      if (expanded) {
        const contents = document.createElement('div');
        contents.className = `project-folder-contents${!railWasExpandedFolders.has(folder.id) ? ' is-opening' : ''}`;
        contents.setAttribute('role', 'group');
        contents.setAttribute('aria-label', `${folder.name} contents`);
        for (const sub of subEntries) contents.append(renderFolderBranch(sub, depth + 1));
        for (const member of members) contents.append(renderProjectBranch(member, { inFolder: folder, depth: depth + 1 }));
        if (!subEntries.length && !members.length) {
          const empty = document.createElement('span');
          empty.className = 'history-folder-empty-rail';
          empty.textContent = 'Empty';
          contents.append(empty);
        }
        group.append(contents);
      }
      return group;
    };

    const nodes = visibleTop.map((entry) => (entry.kind === 'folder' ? renderFolderBranch(entry) : renderProjectBranch(entry.project)));

    // Conditional Unassigned group: shown only when projectless/orphaned chats exist.
    if (unassignedStats.sessions.length) {
      const expanded = railExpandedProjectIds.has('__unassigned__');
      const branch = document.createElement('div');
      branch.className = `project-branch is-unassigned${expanded ? ' is-expanded' : ''}`;
      branch.dataset.id = '__unassigned__';
      const item = document.createElement('div');
      item.className = `project-item is-unassigned${expanded ? ' is-expanded' : ''}${unassignedStats.waiting && !expanded ? ' is-waiting' : ''}`;
      item.setAttribute('role', 'treeitem');
      item.setAttribute('aria-expanded', String(expanded));
      item.dataset.id = '__unassigned__';
      if (unassignedStats.latestAgent) item.dataset.agent = unassignedStats.latestAgent;
      const tile = document.createElement('button');
      tile.type = 'button'; tile.className = `project-tile is-unassigned-tile${expanded ? ' is-expanded' : ''}${!expanded && unassignedStats.waiting ? ' is-waiting' : ''}`;
      const countText = `${unassignedStats.sessions.length} chat${unassignedStats.sessions.length === 1 ? '' : 's'}`;
      tile.title = `Unassigned · ${countText}`;
      tile.setAttribute('aria-label', `Unassigned chats · ${countText}`);
      tile.setAttribute('aria-expanded', String(expanded));
      const mark = document.createElement('span');
      mark.className = 'project-mark';
      mark.innerHTML = UNASSIGNED_SVG;
      const unassignedWide = document.createElement('span');
      unassignedWide.className = 'project-wide-info';
      const unassignedWideName = document.createElement('span');
      unassignedWideName.className = 'project-wide-name';
      unassignedWideName.textContent = 'Unassigned';
      unassignedWide.append(unassignedWideName);
      tile.append(mark);
      attachRailLabel(item, tile, unassignedWide);
      const toggleUnassigned = () => {
        if (expanded) railExpandedProjectIds.delete('__unassigned__');
        else railExpandedProjectIds.add('__unassigned__');
        saveRailTreeState();
        renderProjectList();
      };
      tile.addEventListener('click', toggleUnassigned);
      const peek = document.createElement('div');
      peek.className = 'project-peek'; peek.setAttribute('aria-hidden', 'true');
      const clipId = `project-peek-${++projectPeekCount}`;
      peek.innerHTML = `<svg class="project-peek-shape"><defs><clipPath id="${clipId}"><path/></clipPath></defs><g clip-path="url(#${clipId})"><path class="project-peek-fill"/><path class="project-peek-rim"/></g></svg><div class="project-peek-text"><span class="project-peek-title">Unassigned</span><span class="project-peek-sub"></span></div><span class="project-peek-mark"><span class="project-mark">${UNASSIGNED_SVG}</span></span>`;
      peek.querySelector('.project-peek-sub').textContent = countText;
      peek.addEventListener('click', toggleUnassigned);
      projectPeekShapes.observe(peek);
      item.addEventListener('mouseenter', () => sizePeek(item));
      item.append(tile, peek);
      if (!expanded && unassignedStats.running) {
        const orb = document.createElement('span');
        orb.className = 'pending-orb history-spinner';
        orb.setAttribute('aria-hidden', 'true');
        item.append(orb);
      }
      branch.append(item);
      if (expanded) branch.append(renderChatsTray('__unassigned__', 'Unassigned', unassignedStats.sessions, { allowNewChat: false }));
      nodes.push(branch);
    }

    const all = document.createElement('div');
    all.className = 'project-item is-all'; all.setAttribute('role', 'treeitem');
    const hiddenLive = railProjects.filter((project) => !visibleProjectIds.has(project.id) && (projectStats.get(project.id)?.running || projectStats.get(project.id)?.waiting || project.id === target)).length;
    const allLabel = `All projects · ${railProjects.length}${hiddenLive ? ` · ${hiddenLive} hidden project${hiddenLive === 1 ? '' : 's'} running` : ''}`;
    all.innerHTML = '<button type="button" class="project-tile" id="allProjectsBtn" aria-haspopup="dialog"><span class="project-mark"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><rect x="2" y="2" width="4.5" height="4.5" rx="1"/><rect x="9.5" y="2" width="4.5" height="4.5" rx="1"/><rect x="2" y="9.5" width="4.5" height="4.5" rx="1"/><rect x="9.5" y="9.5" width="4.5" height="4.5" rx="1"/></svg></span><span class="project-wide-info"><span class="project-wide-name">All projects</span></span></button>';
    attachRailLabel(all, all.firstChild, all.querySelector('.project-wide-info'));
    all.firstChild.title = allLabel; all.firstChild.setAttribute('aria-label', allLabel);
    all.firstChild.setAttribute('aria-expanded', String(projectModal?.el.hidden === false));
    all.firstChild.addEventListener('click', () => { renderProjectGallery(); toggleModal(projectModal); });
    if (hiddenLive) { const dot = document.createElement('i'); dot.className = 'project-overflow-live'; all.append(dot); }

    projectList.replaceChildren(projectFocus, ...nodes, all);
    projectList.querySelectorAll('.project-item').forEach(sizePeek);

    // Position the gliding focus ring on the working project (or its collapsed parent folder).
    let focusEl = null;
    if (target) {
      focusEl = projectList.querySelector(`.project-item[data-id="${CSS.escape(target)}"]`);
      if (!focusEl) {
        const f = folderOfProject.get(target);
        if (f) focusEl = projectList.querySelector(`.project-item[data-folder-id="${CSS.escape(f.id)}"]`);
      }
    }
    const wasBusy = projectList.classList.contains('is-busy');
    projectList.classList.toggle('is-busy', Boolean(focusEl));
    railFocusEl = focusEl;
    if (focusEl) {
      const y = projectFocusY(focusEl);
      if (!wasBusy) {
        projectFocus.style.transition = 'none';
        projectFocus.style.transform = `translateY(${Math.round(y)}px)`;
        void projectFocus.offsetHeight;
        projectFocus.style.transition = '';
      } else {
        projectFocus.style.transform = `translateY(${Math.round(y)}px)`;
      }
      if (!REDUCED_MOTION.matches && railWorkingShown && railWorkingShown !== target) focusEl.firstChild?.animate([{ scale: '0.9' }, { scale: '1.06', offset: 0.55 }, { scale: '1' }], { duration: 520, easing: 'cubic-bezier(0.34, 1.36, 0.64, 1)' });
    }
    railWorkingShown = target;
    railWasExpandedProjects = new Set(railExpandedProjectIds);
    railWasExpandedFolders = new Set(railExpandedFolderIds);
    window.railChatRenderer?.glide?.(before, projectList);
    syncBranchSpines();
    requestAnimationFrame(syncBranchSpines);
    railDock?.onRender();
    syncRailScrollState();

    // If a drag-create just produced a new folder, immediately open inline rename on it.
    if (railPendingRenameFolderIds) {
      const created = railProjectFolders.find((f) => !railPendingRenameFolderIds.has(f.id));
      if (created) {
        railPendingRenameFolderIds = null;
        const folderItem = projectList.querySelector(`.project-item[data-folder-id="${CSS.escape(created.id)}"]`);
        if (folderItem?._startFolderRename) requestAnimationFrame(() => folderItem._startFolderRename());
      }
    }
    renderProjectGallery();
  }

  // Dragging a project out of an expanded folder tray onto the outer pill ungroups it.
  projectList.addEventListener('dragover', (event) => {
    const folderOut = railDraggingFolderId && folderById(railDraggingFolderId)?.parentId;
    if (!folderOut && (!railDraggingProjectId || !railDraggingFromFolderId)) return;
    if (event.target?.closest?.('.project-folder-group')) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    clearRailDropTargets();
    projectList.classList.add('is-ungroup-drop');
  });
  projectList.addEventListener('drop', (event) => {
    const movingFolder = railDraggingFolderId && folderById(railDraggingFolderId)?.parentId ? railDraggingFolderId : null;
    if (!movingFolder && (!railDraggingProjectId || !railDraggingFromFolderId)) return;
    if (event.target?.closest?.('.project-folder-group')) return;
    event.preventDefault();
    const sourceId = railDraggingProjectId;
    setRailDragging(false);
    if (movingFolder) vscode.postMessage({ type: 'setProjectFolderParent', id: movingFolder, parentId: null });
    else vscode.postMessage({ type: 'setProjectFolder', projectId: sourceId, folderId: null });
  });
  window.addEventListener('rail-chat-renderer-ready', () => renderProjectList());
  window.addEventListener('rail-rename-done', () => renderProjectList());

  const topbar = document.querySelector('.topbar');
  let setSidebarPreview = () => {};
  const railScroll = document.querySelector('.rail-scroll');
  const railEl = railScroll?.closest('.rail') || null;
  let railFocusEl = null;
  let railDock = null;

  function projectFocusY(el) {
    let y = 0;
    let cur = el;
    while (cur && cur !== projectList) {
      y += cur.offsetTop;
      cur = cur.offsetParent;
    }
    const top = cur === projectList
      ? y
      : el.getBoundingClientRect().top - projectList.getBoundingClientRect().top - projectList.clientTop;
    return top - 3;
  }

  function syncBranchSpines() {
    if (!projectList) return;
    const trays = projectList.querySelectorAll('.project-chats-tray');
    for (const tray of trays) {
      const svg = tray.querySelector(':scope > .project-spine-svg');
      if (!svg) continue;
      const rows = tray.querySelectorAll(':scope > .history-item');
      if (!rows.length) {
        if (svg._lastD !== '') {
          svg._lastD = '';
          svg.setAttribute('height', '0');
          svg.setAttribute('viewBox', '0 0 14 0');
          svg.querySelector('.project-spine-path')?.setAttribute('d', '');
        }
        continue;
      }
      // SVG sits at top: -3.5px relative to .project-chats-tray so y=0 kisses cleanly under the project squircle's right corner.
      const topOffset = 3.5;
      const trunkX = 9.5;
      const endX = 4.0;
      const centers = [];
      for (const row of rows) {
        centers.push(row.offsetTop + row.offsetHeight / 2 + topOffset);
      }
      const lastY = centers[centers.length - 1];
      const rLast = Math.min(5.0, Math.max(2, lastY));
      const parts = [
        `M${trunkX} 0 L${trunkX} ${(lastY - rLast).toFixed(2)} Q${trunkX} ${lastY.toFixed(2)} ${(trunkX - rLast).toFixed(2)} ${lastY.toFixed(2)} L${endX} ${lastY.toFixed(2)}`,
      ];
      for (let i = 0; i < centers.length - 1; i++) {
        const cy = centers[i];
        const r = Math.min(5.0, Math.max(2, cy));
        parts.push(`M${trunkX} ${(cy - r).toFixed(2)} Q${trunkX} ${cy.toFixed(2)} ${(trunkX - r).toFixed(2)} ${cy.toFixed(2)} L${endX} ${cy.toFixed(2)}`);
      }
      const d = parts.join(' ');
      if (d !== svg._lastD) {
        svg._lastD = d;
        const h = Math.ceil(lastY + 6);
        svg.setAttribute('height', String(h));
        svg.setAttribute('viewBox', `0 0 14 ${h}`);
        svg.querySelector('.project-spine-path')?.setAttribute('d', d);
      }
    }
  }

  function syncRailScrollState() {
    if (!railScroll || !railEl) return;
    const canTop = railScroll.scrollTop > 2;
    const canBottom = railScroll.scrollTop + railScroll.clientHeight < railScroll.scrollHeight - 2;
    railEl.classList.toggle('can-scroll-top', canTop);
    railEl.classList.toggle('can-scroll-bottom', canBottom);
  }

  // Continuous macOS Dock magnification wave for projects, folders, and chat bubbles inside the right rail.
  // Uses snapshotted rest-state item Y coordinates (zero layout-feedback oscillation) with exponential spring smoothing.
  function createRailDock(listEl, scrollEl) {
    const DOCK_SELECTOR = '.project-item:not(.rail-skeleton), .project-chats-tray .history-item, .project-chats-add';
    const RADIUS = 96;
    const BOW_PX = 13.5;
    const SPRING_SPEED = 20;
    let items = [];
    let pointerActive = false;
    let pointerClientY = 0;
    let rafId = 0;
    let lastTime = 0;
    let needsMeasure = true;

    const clearItemVars = (el) => {
      el.style.removeProperty('--dock-s');
      el.style.removeProperty('--dock-x');
      el.style.removeProperty('--dock-pad');
      el.style.removeProperty('--dock-z');
      el.style.removeProperty('--dock-lift');
    };

    const syncFocusRing = () => {
      if (!railFocusEl || !railFocusEl.isConnected || !listEl.classList.contains('is-busy')) return;
      const y = projectFocusY(railFocusEl);
      const entry = items.find((it) => it.el === railFocusEl);
      const scale = entry ? entry.cur : 1;
      const dx = -(scale - 1) * BOW_PX;
      if (Math.abs(scale - 1) > 0.001) {
        projectFocus.style.transform = `translate3d(${dx.toFixed(2)}px, ${y.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`;
      } else {
        projectFocus.style.transform = `translateY(${Math.round(y)}px)`;
      }
    };

    const layoutTopIn = (el, ancestor) => {
      let y = 0;
      let cur = el;
      while (cur && cur !== ancestor) {
        y += cur.offsetTop;
        cur = cur.offsetParent;
      }
      return cur === ancestor ? y : null;
    };

    const measureRestPositions = () => {
      const prevScales = new Map(items.map((it) => [it.el, it.cur]));
      const els = [...listEl.querySelectorAll(DOCK_SELECTOR)];
      // Temporarily clear vertical dock padding during measurement so rest Y is exact without visual flicker.
      for (const el of els) el.style.removeProperty('--dock-pad');
      const scrollRect = scrollEl.getBoundingClientRect();
      const st = scrollEl.scrollTop;
      items = els.map((el) => {
        const isAdd = el.classList.contains('project-chats-add');
        const isChat = el.classList.contains('history-item');
        // Use offsetTop walk (pure layout geometry, immune to glideHistory / folder-contents-in transforms).
        const layoutTop = layoutTopIn(el, scrollEl);
        const restContentY = layoutTop !== null
          ? layoutTop + el.offsetHeight / 2
          : (el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2) - scrollRect.top + st;
        return {
          el,
          restContentY,
          baseH: isAdd ? 16 : isChat ? 25 : 34,
          maxExtra: isAdd ? 0.24 : isChat ? 0.36 : 0.38,
          cur: prevScales.get(el) || 1,
        };
      });
      // Re-apply current padding immediately before any paint can occur.
      for (const it of items) {
        const extra = it.cur - 1;
        if (extra > 0.0008) it.el.style.setProperty('--dock-pad', `${(extra * it.baseH * 0.5).toFixed(2)}px`);
      }
      needsMeasure = false;
    };

    const step = (now) => {
      rafId = 0;
      const dt = lastTime ? Math.min(0.05, Math.max(0.004, (now - lastTime) / 1000)) : 1 / 60;
      lastTime = now;

      if (REDUCED_MOTION.matches || document.body.classList.contains('rail-collapsed')) {
        for (const it of items) { it.cur = 1; clearItemVars(it.el); }
        listEl.classList.remove('is-dock-active');
        syncFocusRing();
        syncBranchSpines();
        return;
      }
      if (needsMeasure || !items.length) measureRestPositions();

      const blocked = railEl?.classList.contains('is-dragging') || Boolean(listEl.querySelector('.is-editing'));
      const active = pointerActive && !blocked;
      const scrollRect = active ? scrollEl.getBoundingClientRect() : null;
      const pointerContentY = active ? (pointerClientY - scrollRect.top + scrollEl.scrollTop) : 0;
      const alpha = 1 - Math.exp(-dt * SPRING_SPEED);

      let anyMoving = false;
      let anyElevated = false;

      for (const it of items) {
        if (!it.el.isConnected) continue;
        let target = 1;
        if (active) {
          const dist = Math.abs(pointerContentY - it.restContentY);
          if (dist < RADIUS) {
            const u = 1 - dist / RADIUS;
            const bell = Math.pow(0.5 * (1 - Math.cos(Math.PI * u)), 1.35);
            target = 1 + bell * it.maxExtra;
          }
        }
        const diff = target - it.cur;
        if (Math.abs(diff) > 0.0008) {
          it.cur += diff * alpha;
          anyMoving = true;
        } else {
          it.cur = target;
        }
        const extra = it.cur - 1;
        if (extra > 0.0008) {
          anyElevated = true;
          const lift = Math.min(1, extra / it.maxExtra);
          const pad = extra * it.baseH * 0.5;
          const dx = -extra * BOW_PX;
          const z = 1 + Math.round(lift * 11);
          it.el.style.setProperty('--dock-s', it.cur.toFixed(4));
          it.el.style.setProperty('--dock-x', `${dx.toFixed(2)}px`);
          it.el.style.setProperty('--dock-pad', `${pad.toFixed(2)}px`);
          it.el.style.setProperty('--dock-z', String(z));
          it.el.style.setProperty('--dock-lift', lift.toFixed(3));
        } else {
          clearItemVars(it.el);
        }
      }

      listEl.classList.toggle('is-dock-active', anyElevated);
      syncFocusRing();
      syncBranchSpines();

      if (anyMoving) {
        rafId = requestAnimationFrame(step);
      } else {
        lastTime = 0;
        syncRailScrollState();
      }
    };

    const wake = () => {
      if (!rafId) {
        lastTime = 0;
        rafId = requestAnimationFrame(step);
      }
    };

    const onPointer = (event) => {
      if (event.pointerType === 'touch') return;
      if (document.body.classList.contains('rail-collapsed')) return;
      pointerActive = true;
      pointerClientY = event.clientY;
      if (needsMeasure || !items.length) measureRestPositions();
      wake();
    };
    const onLeave = () => {
      if (!pointerActive) return;
      pointerActive = false;
      wake();
    };

    listEl.addEventListener('pointerenter', onPointer, { passive: true });
    listEl.addEventListener('pointermove', onPointer, { passive: true });
    listEl.addEventListener('pointerleave', onLeave, { passive: true });
    window.addEventListener('blur', onLeave);
    document.addEventListener('pointerleave', onLeave);
    scrollEl.addEventListener('scroll', () => {
      syncRailScrollState();
      if (pointerActive) wake();
    }, { passive: true });

    return {
      onRender() {
        items = [];
        needsMeasure = true;
        listEl.classList.remove('is-dock-active');
        if (pointerActive) {
          requestAnimationFrame(() => {
            measureRestPositions();
            wake();
          });
        }
      },
      invalidate() {
        needsMeasure = true;
        if (pointerActive || items.some(it => it.cur > 1)) wake();
        else syncFocusRing();
      },
    };
  }

  if (railScroll) {
    // Unified Projects section under Usage: Folders -> Projects -> Chats dropdowns.
    projectBar.classList.add('launcher-section', 'is-rail', 'is-grow');
    const label = document.createElement('div');
    label.className = 'launcher-label'; label.textContent = 'Projects';
    projectBar.prepend(label);
    projectBar.insertBefore(projectList, projectBtn);
    projectBar.hidden = false;
    projectBtn.hidden = true;
    projectList.setAttribute('aria-busy', 'true');
    projectList.setAttribute('aria-label', 'Projects and chats');
    projectList.innerHTML = Array.from({ length: 3 }, () => '<div class="project-item rail-skeleton" aria-hidden="true"><i class="rail-skeleton-tile skeleton"></i></div>').join('');
    const legacyGrow = railScroll.querySelector('.launcher-section.is-grow');
    if (legacyGrow) legacyGrow.before(projectBar);
    else railScroll.append(projectBar);

    railDock = createRailDock(projectList, railScroll);
    // Keep the compact dock on narrow widths and reveal labels when they have room.
    if (railEl && document.body.classList.contains('has-rail')) {
      const RAIL_STORE_KEY = 'clanker.railSize.v1';
      const RAIL_DEFAULT = 58; // the slim rail, which is scale 1
      const RAIL_MIN = 44;
      const RAIL_COLLAPSE_PX = 34;
      const maxRailWidth = () => Math.max(RAIL_DEFAULT, Math.min(720, window.innerWidth - 260));

      const resizer = document.createElement('div');
      resizer.className = 'rail-resizer';
      resizer.setAttribute('role', 'separator');
      resizer.setAttribute('aria-orientation', 'vertical');
      resizer.setAttribute('aria-label', 'Resize sidebar');
      resizer.tabIndex = 0;
      resizer.title = 'Drag to resize or hide the sidebar · Double-click to reset the width';
      resizer.innerHTML = '<span class="rail-resizer-grip" aria-hidden="true"></span>';
      railEl.prepend(resizer);

      const reopenBtn = document.createElement('button');
      reopenBtn.type = 'button';
      reopenBtn.className = 'rail-reopen-btn';
      reopenBtn.setAttribute('aria-label', 'Show sidebar');
      reopenBtn.title = 'Show sidebar (or drag left)';
      reopenBtn.hidden = true;
      reopenBtn.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2.5" width="12" height="11" rx="2.2"/><path d="M10.25 2.5v11"/><path d="M7.4 6.2 5.6 8l1.8 1.8"/></svg>';
      document.body.append(reopenBtn);

      let railWidth = RAIL_DEFAULT;
      let railCollapsed = false;
      let preferredWidth = RAIL_DEFAULT;
      let sidebarPreview = false;

      const saveRailSize = () => {
        try { localStorage.setItem(RAIL_STORE_KEY, JSON.stringify({ width: preferredWidth, collapsed: railCollapsed })); } catch { /* ignore */ }
      };
      const loadRailSize = () => {
        try {
          const raw = JSON.parse(localStorage.getItem(RAIL_STORE_KEY) || 'null');
          if (raw && typeof raw === 'object') {
            if (Number.isFinite(raw.width) && raw.width >= RAIL_MIN) preferredWidth = Math.min(720, Math.round(raw.width));
            if (raw.collapsed === true) railCollapsed = true;
          }
        } catch { /* ignore */ }
      };

      const applyRailLayout = (width, collapsed, { persist = false } = {}) => {
        railCollapsed = Boolean(collapsed);
        const clamped = Math.round(Math.min(maxRailWidth(), Math.max(RAIL_MIN, width)));
        if (persist) preferredWidth = Math.round(Math.max(RAIL_MIN, width));
        railWidth = clamped;
        const effectiveW = railCollapsed ? (sidebarPreview ? RAIL_DEFAULT : 0) : railWidth;
        document.body.style.setProperty('--rail-w', `${effectiveW}px`);
        document.body.classList.toggle('rail-collapsed', effectiveW === 0);
        railEl.inert = railCollapsed;
        resizer.setAttribute('aria-valuenow', String(effectiveW));
        resizer.setAttribute('aria-valuemin', '0');
        resizer.setAttribute('aria-valuemax', String(maxRailWidth()));
        if (!document.body.classList.contains('rail-resizing')) reopenBtn.hidden = effectiveW > 0;
        if (persist) saveRailSize();
        railDock?.invalidate();
        syncBranchSpines();
        syncRailScrollState();
        requestAnimationFrame(() => { syncBranchSpines(); syncRailScrollState(); });
      };

      loadRailSize();
      applyRailLayout(preferredWidth, railCollapsed);
      setSidebarPreview = active => {
        if (sidebarPreview === active) return;
        sidebarPreview = active;
        if (railCollapsed) applyRailLayout(preferredWidth, true);
      };

      const startDrag = (event, { fromReopen = false } = {}) => {
        if (event.button !== 0 || !event.isPrimary) return;
        const startX = event.clientX;
        let moved = false;
        let lastRawW = fromReopen ? 0 : railWidth;
        const widthAtStart = lastRawW;
        const captureEl = event.currentTarget;
        try { captureEl.setPointerCapture(event.pointerId); } catch { /* synthetic events */ }

        const onMove = (ev) => {
          const dx = ev.clientX - startX;
          if (!moved && Math.abs(dx) < 3) return;
          if (!moved) {
            moved = true;
            document.body.classList.add('rail-resizing');
          }
          const rawW = fromReopen ? window.innerWidth - ev.clientX : widthAtStart - dx;
          lastRawW = rawW;
          if (rawW < RAIL_COLLAPSE_PX) {
            document.body.classList.add('rail-will-collapse');
            applyRailLayout(RAIL_MIN, false, { persist: false });
          } else {
            document.body.classList.remove('rail-will-collapse');
            applyRailLayout(rawW, false, { persist: false });
          }
        };
        const finish = (ev) => {
          captureEl.removeEventListener('pointermove', onMove);
          captureEl.removeEventListener('pointerup', finish);
          captureEl.removeEventListener('pointercancel', finish);
          captureEl.removeEventListener('lostpointercapture', finish);
          document.body.classList.remove('rail-resizing', 'rail-will-collapse');
          if (!moved) return;
          if (ev.type !== 'pointerup') applyRailLayout(preferredWidth, fromReopen);
          else if (lastRawW < RAIL_COLLAPSE_PX) applyRailLayout(preferredWidth, true, { persist: true });
          else applyRailLayout(Math.min(lastRawW, maxRailWidth()), false, { persist: true });
          if (!railCollapsed && fromReopen) resizer.focus();
        };
        captureEl.addEventListener('pointermove', onMove);
        captureEl.addEventListener('pointerup', finish);
        captureEl.addEventListener('pointercancel', finish);
        captureEl.addEventListener('lostpointercapture', finish);
      };

      resizer.addEventListener('pointerdown', (event) => { event.preventDefault(); startDrag(event); });
      resizer.addEventListener('dblclick', () => applyRailLayout(RAIL_DEFAULT, false, { persist: true }));
      resizer.addEventListener('keydown', (event) => {
        const step = event.shiftKey ? 48 : 12;
        if (event.key === 'ArrowLeft') {
          event.preventDefault();
          applyRailLayout(Math.min(maxRailWidth(), railWidth + step), false, { persist: true });
        } else if (event.key === 'ArrowRight') {
          event.preventDefault();
          if (railWidth - step < RAIL_COLLAPSE_PX) {
            applyRailLayout(preferredWidth, true, { persist: true });
            reopenBtn.focus();
          } else applyRailLayout(railWidth - step, false, { persist: true });
        } else if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          applyRailLayout(preferredWidth, true, { persist: true });
          reopenBtn.focus();
        }
      });
      reopenBtn.addEventListener('pointerdown', (event) => startDrag(event, { fromReopen: true }));
      reopenBtn.addEventListener('click', () => {
        if (railCollapsed) {
          applyRailLayout(preferredWidth, false, { persist: true });
          resizer.focus();
        }
      });
      window.addEventListener('resize', () => {
        applyRailLayout(preferredWidth, railCollapsed);
      });
    }
    if (typeof ResizeObserver === 'function') {
      const railRO = new ResizeObserver((entries) => {
        syncRailScrollState();
        syncBranchSpines();
        if (entries.some((entry) => entry.target === railScroll)) railDock?.invalidate();
      });
      railRO.observe(railScroll);
      railRO.observe(projectBar);
    }
    syncRailScrollState();
  } else if (topbar) topbar.prepend(projectBar); else transcriptEl.before(projectBar);

  // ---------- 5-level Real-Time Content Detail / Priority Slider ----------
  const DETAIL_LEVELS = {
    1: { name: 'Minimal', sub: 'Answers, live steps & media' },
    2: { name: 'Clean', sub: '+ steps & latest thought' },
    3: { name: 'Balanced', sub: '+ thoughts & current steps' },
    4: { name: 'Detailed', sub: '+ unfolded steps & metadata' },
    5: { name: 'Everything', sub: '+ raw & flagged events' },
  };
  let currentDetailLevel = Math.min(5, Math.max(1, Math.round(Number(window.DETAIL_LEVEL) || 3)));
  let detailSliderEl = null;

  // ---------- Detail level 3: a stretch of steps as one line (Atlas v0.3) ----------
  // Chevron, how many steps, and a few facts (e.g. failure count).
  // The current stretch (tool cards after the last thought or checklist) gets a strip before it that folds the cards;
  // finished stretches reuse the "N steps" row. Cards stay where they are, so every other step routine is unaffected.
  const STEP_CARD = '.tool-card:not(.tool-todo)';
  const openStepRuns = new WeakSet(); // first card of a stretch whose strip the reader opened
  const stepSync = { queued: false, all: false, turns: new Set() };
  const stepObserver = new MutationObserver((records) => {
    if (currentDetailLevel !== 3) return;
    for (const record of records) {
      const target = record.target.nodeType === 1 ? record.target : record.target.parentElement;
      if (record.type === 'attributes' && !target?.matches?.('.tool-card')) continue;
      const turn = target?.closest?.('.turn');
      if (turn) { queueStepSync(turn); continue; }
      for (const node of record.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (node.matches('.turn')) queueStepSync(node);
        else node.querySelectorAll('.turn').forEach(queueStepSync);
      }
    }
  });
  const STEP_OBSERVE = { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] };
  stepObserver.observe(transcriptEl, STEP_OBSERVE);

  function queueStepSync(turn) {
    if (turn) stepSync.turns.add(turn); else stepSync.all = true;
    if (stepSync.queued) return;
    stepSync.queued = true;
    requestAnimationFrame(runStepSync);
  }

  const detailRoots = () => [transcriptEl, document.querySelector('#agentsModal .agents-pane')].filter(Boolean);

  function runStepSync() {
    stepSync.queued = false;
    const turns = stepSync.all
      ? detailRoots().flatMap((root) => [...root.querySelectorAll('.turn')])
      : [...stepSync.turns];
    stepSync.all = false;
    stepSync.turns.clear();
    if (currentDetailLevel !== 3) return;
    stepObserver.disconnect(); // our own edits are not news
    try { for (const turn of turns) if (turn.isConnected) syncStepLines(turn); } finally {
      for (const root of detailRoots()) stepObserver.observe(root, STEP_OBSERVE);
    }
  }

  function dropStepStrips(host) {
    for (const strip of host.querySelectorAll(':scope > .step-strip')) strip.remove();
  }

  // The unbroken run of tool cards at the end of a turn (the Thinking pill and our own strip do not break it).
  function liveStepRun(host) {
    const run = [];
    for (let el = host.lastElementChild; el; el = el.previousElementSibling) {
      if (el === pendingEl || el.classList.contains('step-strip')) continue;
      if (!el.matches(STEP_CARD)) break;
      run.unshift(el);
    }
    return run;
  }

  // Fills a line's facts from its cards; touches the DOM only when something changed.
  function fillStepLine(line, cards) {
    let failed = 0;
    for (const card of cards) if (card.classList.contains('is-error')) failed += 1;
    const sig = String(failed);
    if (line.dataset.stepSig === sig) return;
    line.dataset.stepSig = sig;
    let facts = line.querySelector(':scope > .step-facts');
    if (!facts) { facts = document.createElement('span'); facts.className = 'step-facts'; line.append(facts); }
    facts.replaceChildren();
    if (failed) {
      const bad = document.createElement('span');
      bad.className = 'is-failed';
      bad.textContent = `${failed} failed`;
      facts.append(bad);
    }
  }

  function syncStepLines(turn) {
    for (const block of turn.querySelectorAll(':scope > .work-summary:not(.is-empty)')) {
      const line = block.querySelector(':scope > summary');
      const cards = [...block.querySelectorAll(STEP_CARD)];
      if (line && cards.length) fillStepLine(line, cards);
    }
    const run = turn.classList.contains('is-done') ? [] : liveStepRun(turn);
    const strips = [...turn.querySelectorAll(':scope > .step-strip')];
    if (run.length < 2) { strips.forEach((strip) => strip.remove()); return; }
    let strip = strips.find((el) => el.nextElementSibling === run[0]);
    for (const extra of strips) if (extra !== strip) extra.remove();
    if (!strip) {
      strip = document.createElement('button');
      strip.type = 'button';
      strip.className = 'step-strip';
      const open = openStepRuns.has(run[0]);
      strip.classList.toggle('is-open', open);
      strip.setAttribute('aria-expanded', String(open));
      strip.innerHTML = `${CHEVRON}<b class="step-count"></b>`;
      turn.insertBefore(strip, run[0]);
    }
    const label = `${run.length} steps`;
    const count = strip.querySelector('.step-count');
    if (count.textContent !== label) {
      const grew = run.length > Number(count.dataset.steps) && !strip.classList.contains('is-open');
      count.textContent = label;
      count.dataset.steps = String(run.length);
      if (grew && !REDUCED_MOTION.matches) {
        count.getAnimations().forEach(animation => animation.cancel());
        count.animate([
          { opacity: 0.6, transform: 'translateY(2px)' },
          { opacity: 1, transform: 'translateY(0)' },
        ], { duration: 180, easing: 'ease-out' });
      }
    }
    fillStepLine(strip, run);
  }

  transcriptEl.addEventListener('click', (event) => {
    const strip = event.target.closest?.('.step-strip');
    if (!strip) return;
    const open = strip.classList.toggle('is-open');
    strip.setAttribute('aria-expanded', String(open));
    const first = strip.nextElementSibling;
    if (first) { if (open) openStepRuns.add(first); else openStepRuns.delete(first); }
    if (open && stickToEnd) scrollTranscriptToEnd(true);
  });

  function syncDetailBundles(level) {
    for (const root of detailRoots()) {
      if (level >= 4) {
        root.querySelectorAll('.work-summary:not([open])').forEach((el) => {
          el.dataset.detailAuto = '1';
          el.open = true;
        });
      } else {
        root.querySelectorAll('.work-summary[data-detail-auto="1"]').forEach((el) => {
          el.open = false;
          delete el.dataset.detailAuto;
        });
      }
    }
  }

  function applyDetailLevel(level, { persist = false } = {}) {
    const lvl = Math.min(5, Math.max(1, Math.round(Number(level) || 3)));
    currentDetailLevel = lvl;
    window.DETAIL_LEVEL = lvl;
    document.body.dataset.detailLevel = String(lvl);
    if (lvl === 3) queueStepSync(null);
    if (lvl >= 4) {
      for (const root of detailRoots()) syncPriorThoughtFolds(root);
      syncDetailBundles(lvl);
    } else {
      syncDetailBundles(lvl);
      for (const root of detailRoots()) syncPriorThoughtFolds(root);
    }
    if (detailSliderEl) {
      const pct = ((lvl - 1) / 4) * 100;
      const meta = DETAIL_LEVELS[lvl];
      detailSliderEl.style.setProperty('--detail-pct', `${pct}%`);
      detailSliderEl.dataset.level = String(lvl);
      detailSliderEl.setAttribute('aria-valuenow', String(lvl));
      detailSliderEl.setAttribute('aria-valuetext', `${lvl} · ${meta.name}: ${meta.sub}`);
      const thumb = detailSliderEl.querySelector('.detail-thumb');
      if (thumb) thumb.textContent = String(lvl);
      const tipTitle = detailSliderEl.querySelector('.detail-flyout-title');
      const tipSub = detailSliderEl.querySelector('.detail-flyout-sub');
      if (tipTitle) tipTitle.textContent = `${lvl} · ${meta.name}`;
      if (tipSub) tipSub.textContent = meta.sub;
      detailSliderEl.querySelectorAll('.detail-pip').forEach((pip) => {
        const n = Number(pip.dataset.level);
        pip.classList.toggle('is-filled', n <= lvl);
        pip.classList.toggle('is-current', n === lvl);
      });
    }
    window.dispatchEvent(new CustomEvent('clanker-detail-changed', { detail: { level: lvl } }));
    if (persist) vscode.postMessage({ type: 'setDetailLevel', level: lvl });
  }
  window.setClankerDetailLevel = applyDetailLevel;

  // ---------- Global Clanker Controller Volume (0..100%) ----------
  const clampMediaVolume = (value) => {
    const n = Number(value);
    return Number.isFinite(n) ? Math.min(100, Math.max(0, Math.round(n))) : 100;
  };
  let currentMediaVolume = clampMediaVolume(window.CLANKER_VOLUME ?? 100);
  window.CLANKER_VOLUME = currentMediaVolume;
  function applyMediaVolume(volume, { persist = false } = {}) {
    const next = clampMediaVolume(volume);
    currentMediaVolume = next;
    window.CLANKER_VOLUME = next;
    window.dispatchEvent(new CustomEvent('clanker-volume-changed', { detail: { volume: next } }));
    if (persist) vscode.postMessage({ type: 'setMediaVolume', volume: next });
  }
  window.setClankerVolume = applyMediaVolume;

  function mountDetailSlider() {
    const slider = document.createElement('div');
    slider.className = 'detail-slider';
    slider.id = 'detailSlider';
    slider.tabIndex = 0;
    slider.setAttribute('role', 'slider');
    slider.setAttribute('aria-label', 'Content detail level');
    slider.setAttribute('aria-orientation', 'vertical');
    slider.setAttribute('aria-valuemin', '1');
    slider.setAttribute('aria-valuemax', '5');
    slider.innerHTML = `<div class="detail-track"><div class="detail-fill"></div><div class="detail-pips">${[5, 4, 3, 2, 1].map((n) => `<span class="detail-pip" data-level="${n}"></span>`).join('')}</div><div class="detail-thumb" aria-hidden="true">3</div></div><div class="detail-flyout" aria-hidden="true"><strong class="detail-flyout-title">3 · Balanced</strong><span class="detail-flyout-sub">+ thoughts &amp; tool cards</span></div>`;

    const levelFromPointer = (clientY) => {
      const track = slider.querySelector('.detail-track');
      const rect = track.getBoundingClientRect();
      if (!rect.height) return currentDetailLevel;
      const ratio = 1 - Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
      return Math.min(5, Math.max(1, Math.round(1 + ratio * 4)));
    };
    let dragging = false;
    slider.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      dragging = true;
      slider.classList.add('is-dragging');
      slider.setPointerCapture?.(event.pointerId);
      applyDetailLevel(levelFromPointer(event.clientY), { persist: false });
    });
    slider.addEventListener('pointermove', (event) => {
      if (!dragging) return;
      const next = levelFromPointer(event.clientY);
      if (next !== currentDetailLevel) applyDetailLevel(next, { persist: false });
    });
    const finishDrag = () => {
      if (!dragging) return;
      dragging = false;
      slider.classList.remove('is-dragging');
      applyDetailLevel(currentDetailLevel, { persist: true });
    };
    slider.addEventListener('pointerup', finishDrag);
    slider.addEventListener('pointercancel', finishDrag);
    slider.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowUp' || event.key === 'ArrowRight') { event.preventDefault(); applyDetailLevel(currentDetailLevel + 1, { persist: true }); }
      else if (event.key === 'ArrowDown' || event.key === 'ArrowLeft') { event.preventDefault(); applyDetailLevel(currentDetailLevel - 1, { persist: true }); }
      else if (event.key === 'Home') { event.preventDefault(); applyDetailLevel(1, { persist: true }); }
      else if (event.key === 'End') { event.preventDefault(); applyDetailLevel(5, { persist: true }); }
    });

    const railScroll = document.querySelector('.rail-scroll');
    if (railScroll) {
      const sec = document.createElement('section');
      sec.className = 'launcher-section detail-rail-section';
      sec.innerHTML = '<div class="launcher-label">Detail</div>';
      sec.append(slider);
      const railTop = document.querySelector('.rail-top');
      const host = railTop || railScroll;
      const actions = host.querySelector('.launcher-actions');
      if (actions?.nextSibling) host.insertBefore(sec, actions.nextSibling);
      else host.append(sec);
    } else {
      // Pop-out and editor-tab windows have no rail: they carry no slider of their own and follow the sidebar's level.
      applyDetailLevel(currentDetailLevel, { persist: false });
      return;
    }
    detailSliderEl = slider;
    applyDetailLevel(currentDetailLevel, { persist: false });
  }
  mountDetailSlider();

  const contextStrip = document.createElement('div');
  contextStrip.className = 'attachment-strip composer-context-strip island-bud';
  document.querySelector('.compose-row').insertBefore(contextStrip, document.querySelector('.composer'));
  const attachmentStrip = document.createElement('div');
  attachmentStrip.className = 'composer-attachments';
  const replyStrip = document.createElement('div');
  replyStrip.className = 'reply-strip';
  contextStrip.append(attachmentStrip, replyStrip);
  let replyQuotes = [];
  let selectedSkills = [];
  const REPLY_ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 4.25 2.75 8l3.75 3.75"/><path d="M3 8h6.25a4 4 0 0 1 4 4v.75"/></svg>';
  const QUOTE_KIND_META = {
    code: { label: 'Code', icon: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5.5 4.5-3 3.5 3 3.5M10.5 4.5l3 3.5-3 3.5"/></svg>' },
    diagnostic: { label: 'Quick Fix', icon: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="5.5"/><path d="M8 5.2v3.3M8 10.8h.01"/></svg>' },
    terminal: { label: 'Terminal', icon: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3.5 5 3 3-3 3M8 11h4.5"/></svg>' },
    diff: { label: 'Git Diff', icon: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 3.5v9M3 5.5h4M11 6v6M9 9h4"/></svg>' },
    audio: { label: 'Audio', icon: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" aria-hidden="true"><path d="M3 6.5v3M6 4v8M9 5.5v5M12 3.5v9"/></svg>' },
    cad: { label: 'CAD', icon: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.1 13.4 5.2v5.6L8 13.9 2.6 10.8V5.2z"/><path d="M2.6 5.2 8 8.3l5.4-3.1M8 8.3v5.6"/></svg>' },
    image: { label: 'Image', icon: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.25" y="3" width="11.5" height="10" rx="2"/><circle cx="6" cy="6.4" r="1.05" fill="currentColor" stroke="none"/><path d="m2.8 11.4 3.1-3.1 2.2 2.2 1.8-1.8 3.3 3.3"/></svg>' },
    video: { label: 'Video', icon: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.25" y="3.25" width="11.5" height="9.5" rx="2"/><path d="M6.75 5.8 10.5 8l-3.75 2.2z" fill="currentColor" stroke="none"/></svg>' },
    file: { label: 'File', icon: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.25 2.25h5l3 3v8.5h-8z"/><path d="M9.25 2.25v3h3"/></svg>' },
    comment: { label: 'Comment', icon: REPLY_ICON },
    thought: { label: 'Thought', icon: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.2 3.2A2.4 2.4 0 0 0 3.5 5.8a2.2 2.2 0 0 0 .5 4.2 2.2 2.2 0 0 0 2.2 2.4h1.3V3.2zM9.8 3.2a2.4 2.4 0 0 1 2.7 2.6 2.2 2.2 0 0 1-.5 4.2 2.2 2.2 0 0 1-2.2 2.4H8.5V3.2z"/></svg>' },
    edit: { label: 'Edit', icon: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m10.5 3.1 2.4 2.4M3.2 12.8l.7-2.8 6.9-6.9 2.1 2.1-6.9 6.9z"/></svg>' },
    tool: { label: 'Step', icon: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3.5 5 3 3-3 3M8 11h4.5"/></svg>' },
  };
  function answerPreview({ path: filePath = '', name = '', mediaKind = '', ext = '', bubble = null } = {}) {
    const shown = shownName(name) || baseName(filePath) || 'preview';
    const ref = filePath || shown;
    const cleanExt = String(ext || (ref.includes('.') ? ref.split('.').pop() : '')).replace(/^\./, '').toLowerCase();
    const kind = mediaKind || (window.inlineMedia?.kindForExt?.(cleanExt)) || (CHAT_IMAGE_EXTS.has(cleanExt) ? 'image' : 'file');
    if (kind === 'cad') {
      const fmt = (cleanExt || 'CAD').toUpperCase();
      addReplyQuote(`CAD model (${fmt}): ${ref}`, shown, { kind: 'cad', path: filePath, bubble });
      return;
    }
    if (kind === 'image') { addReplyQuote(`Image: ${ref}`, shown, { kind: 'image', path: filePath, bubble }); return; }
    if (kind === 'audio') { addReplyQuote(`Audio: ${ref}`, shown, { kind: 'audio', path: filePath, bubble }); return; }
    if (kind === 'video') { addReplyQuote(`Video: ${ref}`, shown, { kind: 'video', path: filePath, bubble }); return; }
    addReplyQuote(`File: ${ref}`, shown, { kind: 'file', path: filePath, bubble });
  }
  const QUOTE_HEADER = /^\[([^\]]+)\](?:\(#reply-(\d+)-(\d+)\))?$/;
  function replyAddress(bubble) {
    const turn = bubble?.closest('.turn');
    const index = turn?.querySelector('.msg-group-user')?.dataset.userIndex;
    const part = turn ? [...turn.querySelectorAll('.msg-user, .msg-assistant')].indexOf(bubble) : -1;
    return index != null && part >= 0 ? `${index}-${part}` : '';
  }
  function addReplyQuote(text, source = '', meta = null) {
    const clean = String(text || '').replace(/\r\n?/g, '\n').trim().slice(0, 4000);
    if (!clean) return null;
    const cleanSource = String(source || '').trim();
    const kind = typeof meta?.kind === 'string' && QUOTE_KIND_META[meta.kind] ? meta.kind : '';
    const address = replyAddress(meta?.bubble);
    const filePath = typeof meta?.path === 'string' ? meta.path : '';
    const existing = replyQuotes.find((q) => q.text === clean && q.source === cleanSource && q.address === address);
    if (existing) { promptInput.focus(); return existing.id; }
    if (replyQuotes.length >= 6) replyQuotes.shift();
    const id = `q-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    replyQuotes.push({ id, text: clean, source: cleanSource, kind, address, path: filePath });
    renderReplyQuotes();
    promptInput.focus();
    return id;
  }
  function updateReplyQuote(id, patch = {}) {
    if (!id) return;
    const item = replyQuotes.find((q) => q.id === id);
    if (!item) return;
    if (typeof patch.source === 'string' && patch.source.trim()) item.source = patch.source.trim();
    if (typeof patch.text === 'string' && patch.text.trim()) item.text = patch.text.replace(/\r\n?/g, '\n').trim().slice(0, 4000);
    if (typeof patch.kind === 'string' && QUOTE_KIND_META[patch.kind]) item.kind = patch.kind;
    if (typeof patch.path === 'string') item.path = patch.path;
    renderReplyQuotes();
  }
  function hydrateQuoteThumbnail(thumbEl, filePath, metaEl, kindLabel = 'Image') {
    if (!thumbEl || !filePath) return;
    void loadPreview(filePath).then((reply) => {
      if (!thumbEl.isConnected || !reply || reply.error || !reply.uri) return;
      const img = document.createElement('img');
      img.className = 'quote-media-img';
      img.alt = '';
      img.src = reply.uri;
      img.addEventListener('load', () => {
        if (metaEl && img.naturalWidth && img.naturalHeight) {
          metaEl.textContent = `${img.naturalWidth}×${img.naturalHeight} px · reply`;
        }
      }, { once: true });
      thumbEl.querySelector('.quote-media-fallback')?.replaceWith(img);
      thumbEl.classList.add('has-thumb');
    });
  }
  function replyQuoteChip(quote, { withThumbnail = true } = {}) {
    const isMedia = quote.kind === 'image' || quote.kind === 'video' || quote.kind === 'file';
    const chip = document.createElement('div');
    chip.className = `reply-quote-chip${quote.kind ? ` is-${quote.kind}` : ''}${isMedia ? ' is-media' : ''}`;
    if (quote.kind) chip.dataset.kind = quote.kind;
    const meta = quote.kind ? QUOTE_KIND_META[quote.kind] : null;
    const body = document.createElement('div');
    body.className = 'reply-quote-body';
    if (isMedia) {
      const rawPath = quote.path || quote.text.replace(/^(?:Image|Video|File):\s*/i, '').trim();
      const ref = parseQuoteFileRef(rawPath);
      const displayName = quote.source || ref.label || baseName(ref.file) || meta.label;
      const thumb = document.createElement('span');
      thumb.className = 'quote-media-thumb is-compact';
      thumb.setAttribute('aria-hidden', 'true');
      thumb.innerHTML = `<span class="quote-media-fallback">${meta.icon}</span><span class="quote-reply-pip">${REPLY_ICON}</span>`;
      const nameEl = document.createElement('span');
      nameEl.className = 'reply-quote-name';
      nameEl.textContent = displayName;
      nameEl.title = ref.file || displayName;
      const subEl = document.createElement('span');
      subEl.className = 'reply-quote-text';
      subEl.textContent = `Reply · ${meta.label}`;
      body.append(nameEl, subEl);
      if (withThumbnail && quote.kind === 'image' && ref.file) hydrateQuoteThumbnail(thumb, ref.file, subEl, meta.label);
      chip.append(thumb, body);
      return chip;
    }
    const emblem = document.createElement('span');
    emblem.className = 'reply-quote-icon';
    emblem.innerHTML = meta ? `${meta.icon}<span class="quote-reply-pip">${REPLY_ICON}</span>` : REPLY_ICON;
    if (quote.source || meta || !withThumbnail) {
      const from = document.createElement('span');
      from.className = 'reply-quote-from';
      if (meta) {
        const badge = document.createElement('span');
        badge.className = 'reply-quote-kind';
        badge.textContent = meta.label;
        from.append(badge);
        let chipSource = quote.source || '';
        if (chipSource) {
          const dupPrefix = new RegExp(`^${meta.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s*[·•:-]\\s*)?`, 'i');
          const dupSuffix = new RegExp(`(?:\\s*[·•:-]\\s*)?${meta.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
          chipSource = chipSource.replace(dupPrefix, '').replace(dupSuffix, '').trim();
          if ((quote.kind === 'edit' || quote.kind === 'code' || quote.kind === 'tool') && /[\\/]/.test(chipSource)) {
            const locMatch = chipSource.match(/^(.*?)(:\d[\d–,\s+a-z]*)$/i);
            const rawFile = locMatch ? locMatch[1] : chipSource;
            const shortFile = baseName(rawFile) || rawFile;
            chipSource = locMatch ? `${shortFile}${locMatch[2]}` : shortFile;
          }
          if (chipSource) {
            from.append(document.createTextNode(` ${chipSource}`));
            from.title = quote.source;
          }
        }
      } else {
        from.textContent = quote.source || 'Quoted reply';
      }
      body.append(from);
    }
    const excerpt = document.createElement('span');
    excerpt.className = 'reply-quote-text';
    let preview = quote.text.replace(/^```[^\n]*\n?|\n?```$/g, '').replace(/\s+/g, ' ').trim();
    if (quote.kind === 'comment') {
      preview = quote.text.split('\n').slice(1).join(' ').trim() || preview;
    } else if (quote.kind === 'audio') {
      const am = preview.match(/^Audio clip:\s*(.+?)\s+@\s+([^\s(]+(?:\s*[–—-]\s*[^\s(]+)?)(?:\s*\(([^)]+)\))?$/i);
      if (am) {
        const dir = am[1].includes('/') || am[1].includes('\\') ? am[1].replace(/[\\/][^\\/]+$/, '') : '';
        preview = [am[3] || 'Audio clip', dir].filter(Boolean).join(' · ');
      } else {
        preview = preview.replace(/^Audio:\s*/i, '');
      }
    } else if (quote.kind === 'cad') {
      const cm = preview.match(/^CAD selection \(([^)]+)\):\s*(.+?)\s+[—–-]\s+(.+)$/i);
      if (cm) preview = `${cm[1]} · ${cm[3].replace(/\s+\((?:yaw |2D zoom )[\s\S]+\)$/, '')}`;
      else {
        const pm = preview.match(/^CAD model \(([^)]+)\):\s*(.+)$/i);
        if (pm) preview = `${pm[1]} · ${pm[2]}`;
      }
    }
    excerpt.textContent = !withThumbnail && preview.length > 180 ? `${preview.slice(0, 180)}…` : (preview || quote.text);
    if (withThumbnail) excerpt.title = quote.text;
    body.append(excerpt);
    chip.append(emblem, body);
    return chip;
  }
  function renderReplyQuotes({ syncEdit = true } = {}) {
    replyStrip.replaceChildren(...replyQuotes.map((quote) => {
      const chip = replyQuoteChip(quote);
      const dismiss = document.createElement('button');
      dismiss.type = 'button';
      dismiss.className = 'reply-quote-dismiss';
      dismiss.setAttribute('aria-label', chip.classList.contains('is-media') ? 'Remove reply' : 'Remove quoted text');
      dismiss.title = dismiss.getAttribute('aria-label');
      dismiss.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/></svg>';
      dismiss.addEventListener('click', (event) => {
        event.stopPropagation();
        replyQuotes = replyQuotes.filter((item) => item.id !== quote.id);
        renderReplyQuotes();
      });
      chip.append(dismiss);
      return chip;
    }));
    if (syncEdit) {
      saveQueueEdit?.(false);
      saveDraft?.(false);
    }
    renderComposerState?.();
  }
  function formatQuotedPrompt(quotes, replyText) {
    if (!quotes?.length) return replyText;
    const blocks = quotes.map((q) => {
      const header = q.source ? `> [${q.source}]${q.address ? `(#reply-${q.address})` : ''}\n` : '';
      const lines = q.text.split('\n').map((line) => `> ${line}`);
      return `${header}${lines.join('\n')}`;
    });
    const body = String(replyText || '');
    return body ? `${blocks.join('\n\n')}\n\n${body}` : blocks.join('\n\n');
  }
  function splitSkillLines(raw) {
    const lines = String(raw || '').split(/\r?\n/);
    const skills = [];
    let i = 0, match;
    while ((match = /^use skill (.+)$/.exec(lines[i] || ''))) {
      if (/\s/.test(match[1]) && !plusCatalog.skills.some(skill => skill.name === match[1])) break;
      skills.push(match[1]);
      i++;
    }
    if (skills.length && lines[i] === '') i++;
    return { skills, body: lines.slice(i).join('\n') };
  }
  function withSkillLines(text, skills) {
    return [skills.map(name => `use skill ${name}`).join('\n'), text].filter(Boolean).join('\n\n');
  }
  function extractLeadingQuotes(raw, { attachmentsOnly = false } = {}) {
    const { skills, body: src } = splitSkillLines(raw);
    if (!/^\s*>/.test(src)) return { skills, quotes: [], body: src };
    const lines = src.split('\n');
    const quotes = [];
    let i = 0;
    while (i < lines.length) {
      if (!/^\s*>/.test(lines[i])) break;
      const start = i;
      const block = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) block.push(lines[i++].replace(/^\s*>\s?/, ''));
      const srcMatch = block.length > 1 ? block[0].trim().match(QUOTE_HEADER) : null;
      const source = srcMatch ? srcMatch[1].trim() : '';
      const content = (srcMatch ? block.slice(1) : block).join('\n').trim();
      if (content) {
        const kind = /^(?:Audio clip:\s*.+\s+@\s+|Audio:\s*)/i.test(content) ? 'audio'
          : /^CAD (?:selection|model) \([^)]+\):\s*/i.test(content) ? 'cad'
          : /^Image:\s*/i.test(content) ? 'image'
          : /^Video:\s*/i.test(content) ? 'video'
          : /^File:\s*/i.test(content) ? 'file'
          : /^Review comment on /i.test(content) ? 'comment'
          : '';
        if (attachmentsOnly && !srcMatch && !kind) {
          i = start;
          break;
        }
        const mediaPath = (kind === 'image' || kind === 'video' || kind === 'file') ? content.replace(/^(?:Image|Video|File):\s*/i, '').trim() : '';
        quotes.push({ id: `q-${Date.now()}-${quotes.length}-${Math.random().toString(36).slice(2, 5)}`, text: content, source, kind, path: mediaPath, address: srcMatch?.[2] ? `${srcMatch[2]}-${srcMatch[3]}` : '' });
      }
      while (i < lines.length && !lines[i].trim()) i += 1;
    }
    return { skills, quotes, body: lines.slice(i).join('\n') };
  }
  function composedPromptText(raw = promptInput.value) {
    if (/^\/(undo|verify|architect|loop|worktree|remote-control|rc)(\s|$)/i.test(String(raw || '').trim())) return withSkillLines(raw, selectedSkills);
    return withSkillLines(formatQuotedPrompt(replyQuotes, raw), selectedSkills);
  }
  const attachBtn = document.createElement('button');
  attachBtn.type = 'button'; attachBtn.id = 'attachBtn'; attachBtn.className = 'composer-icon-btn'; attachBtn.title = 'Tools, skills and files (Shift+click attaches files)';
  attachBtn.setAttribute('aria-label', 'Open the + menu: tools, skills and files'); attachBtn.setAttribute('aria-haspopup', 'listbox'); attachBtn.setAttribute('aria-expanded', 'false');
  attachBtn.innerHTML = '<svg viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="M8 3v10M3 8h10" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>';
  document.querySelector('.composer-bar').prepend(attachBtn); // the bar's fixed left end; the pinned tools scroll between it and send

  // ---------- P16-K: full-screen Liquid Glass modals (queue + history) ----------
  // The one trash can: Manage Chats' Delete, a queued turn's Delete and a scheduled prompt's Delete all draw it.
  const TRASH_PATH = '<path d="M2.75 4.25h10.5M6.25 4.25V2.75h3.5v1.5M4.25 4.25l.6 8.4a1 1 0 0 0 1 .93h4.3a1 1 0 0 0 1-.93l.6-8.4M6.75 7v4M9.25 7v4"/>';
  const TRASH_SVG = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${TRASH_PATH}</svg>`;
  const VERIFY_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 1.75 2.75 3.75v4c0 3 2.2 5.2 5.25 6.5 3.05-1.3 5.25-3.5 5.25-6.5v-4z"/><path d="m5.6 8.2 1.7 1.7 3.1-3.4"/></svg>';
  const NOTE_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><path d="M3 4.5h10M3 8h10M3 11.5h6"/></svg>';
  const CLOSE_SVG = '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
  // The suite's one pencil (sources/noun_Pencil_3437310.svg, omeneko / Noun Project): every edit button and the Edit tool card.
  const PENCIL_SVG = '<svg viewBox="7.99 7.95 496.01 496.06" fill="currentColor" aria-hidden="true"><path d="M339.24,100.59a8,8,0,0,0-11.32,0C21.76,406.75,39.26,388,37.51,393.51L8.76,483.11a16,16,0,0,0,20.13,20.13c97.07-31.14,92.2-28.84,96-32.67L411.41,184.08a8,8,0,0,0,0-11.32Z"/><path d="M403.22,25.29,361.86,66.65a8,8,0,0,0,0,11.31L434,150.14a8,8,0,0,0,11.31,0l41.36-41.36A58.65,58.65,0,0,0,504,67C504,14.85,440.44-11.93,403.22,25.29Z"/></svg>';
  const HANDLE_SVG ='<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="6" cy="4" r="1.1"/><circle cx="10" cy="4" r="1.1"/><circle cx="6" cy="8" r="1.1"/><circle cx="10" cy="8" r="1.1"/><circle cx="6" cy="12" r="1.1"/><circle cx="10" cy="12" r="1.1"/></svg>';
  const MODEL_LABELS = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini' };
  let lastFocus = null;
  function createModal(id, title) {
    const el = document.createElement('div');
    el.className = 'fs-modal'; el.id = id; el.hidden = true;
    el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', title);
    el.innerHTML = `<div class="fs-modal-sheet glass" tabindex="-1"><header class="fs-modal-head"><h2></h2><span class="fs-modal-count"></span><button type="button" class="fs-modal-close" aria-label="Close">${CLOSE_SVG}</button></header><div class="fs-modal-body"></div></div>`;
    el.querySelector('h2').textContent = title;
    el.querySelector('.fs-modal-close').addEventListener('click', () => closeModal(el));
    el.addEventListener('mousedown', (event) => { if (event.target === el) closeModal(el); });
    document.body.appendChild(el);
    return { el, body: el.querySelector('.fs-modal-body'), count: el.querySelector('.fs-modal-count') };
  }
  // One popup at a time: opening one closes whichever is open (they used to pile up, and the covered one could no longer
  // be opened again). The button that opened a popup toggles it: a second click closes it.
  function openModal(modal) {
    const others = [...document.querySelectorAll('.fs-modal:not([hidden])')].filter((el) => el !== modal.el);
    if (!others.length) lastFocus = document.activeElement; // the first popup remembers where focus was; a switch keeps that
    others.forEach((el) => {
      if (['historyModal', 'projectsModal', 'agentsModal', 'logsModal', 'treeModal', 'queueCompressModal'].includes(el.id)) closeModal(el);
      else el.hidden = true;
    });
    document.getElementById('loopsBtn')?.setAttribute('aria-expanded', String(modal.el.id === 'loopsModal'));
    document.getElementById('feedbackBtn')?.setAttribute('aria-expanded', String(modal.el.id === 'feedbackModal'));
    document.getElementById('treeBtn')?.setAttribute('aria-expanded', String(modal.el.id === 'treeModal'));
    document.getElementById('allProjectsBtn')?.setAttribute('aria-expanded', String(modal.el.id === 'projectsModal'));
    modal.el.hidden = false;
    setSidebarPreview(modal === settingsModal && modal.el.classList.contains('is-sidebar-settings'));
    if (modal === settingsModal) chatSettings.mountModelPicker();
    if (modal === historyModal) renderHistory(historySessions);
    if (modal === projectModal) renderProjectGallery();
    modal.el.querySelector('.fs-modal-sheet').focus({ preventScroll: true });
  }
  /** Opens the popup, or closes it when it is the one showing. Returns whether it is open now. */
  function toggleModal(modal) {
    if (!modal.el.hidden) { closeModal(modal.el); return false; }
    openModal(modal);
    return true;
  }
  function closeModal(el) {
    if (el.hidden) return;
    el.querySelector('.history-card input, .history-folder-card input.title-edit, .project-gallery input')?.blur();
    el.hidden = true;
    if (el === settingsModal.el) setSidebarPreview(false);
    if (el.id === 'historyModal') {
      closeFolderMenu();
      closeFolderCreator();
      editingFolderChatsId = null;
      historyViewTrash = false;
      trashBtn.setAttribute('aria-pressed', 'false');
      historySearch.placeholder = 'Search chats';
      historyModal.body.replaceChildren();
      reusableHistoryCards.clear();
    }
    if (el.id === 'agentsModal') { agentPane.replaceChildren(); agentLog = null; }
    if (el.id === 'projectsModal') projectModal.body.querySelector('.project-gallery').replaceChildren();
    if (el.id === 'loopsModal') document.getElementById('loopsBtn')?.setAttribute('aria-expanded', 'false');
    if (el.id === 'feedbackModal') document.getElementById('feedbackBtn')?.setAttribute('aria-expanded', 'false');
    if (el.id === 'treeModal') {
      document.getElementById('treeBtn')?.setAttribute('aria-expanded', 'false');
      vscode.postMessage({ type: 'closeGitTree' });
    }
    if (el.id === 'projectsModal') document.getElementById('allProjectsBtn')?.setAttribute('aria-expanded', 'false');
    if (el.id === 'cliSetupModal') { chatSettings.mountModelPicker(); chatSettings.mountAuxiliaryModels(); vscode.postMessage({ type: 'completeCliSetup' }); }
    if (el.id === 'logsModal') logViewer?.hide();
    if (el.id === 'queueCompressModal') onQueueCompressClosed();
    if (lastFocus && document.contains(lastFocus)) lastFocus.focus();
    else if (el.id === 'projectsModal') document.getElementById('allProjectsBtn')?.focus();
  }
  projectModal = createModal('projectsModal', 'All projects');
  projectModal.body.innerHTML = `<div class="project-gallery-tools"><label class="project-gallery-searchbox">${SEARCH_SVG}<input class="project-gallery-search cs-field" type="search" aria-label="Search projects" placeholder="Find a project…"></label><button type="button" class="cs-btn is-quiet project-folder-add-btn" data-action="newFolder">${PROJECT_FOLDER_SVG}<span>New folder</span></button><span class="project-gallery-quota" title="Pinned favorites">${PIN_SVG}<span></span></span></div><div class="project-folder-creator" hidden></div><p class="project-gallery-note">Pin favorites or group projects into folders. Clicking a project in the rail opens its chats dropdown.</p><div class="project-gallery-folders"></div><div class="project-gallery"></div><div class="project-gallery-actions"><button type="button" class="cs-btn" data-action="add">${PLUS_SVG}Add project</button><button type="button" class="cs-btn is-quiet" data-action="manage">Manage projects</button></div>`;
  const projectSearch = projectModal.body.querySelector('.project-gallery-search');
  const projectFolderCreator = projectModal.body.querySelector('.project-folder-creator');
  let projectGalleryEditFolderId = null;
  let projectGalleryDragId = null;
  projectSearch.addEventListener('input', () => renderProjectGallery());
  for (const action of ['add', 'manage']) projectModal.body.querySelector(`[data-action="${action}"]`).addEventListener('click', () => {
    closeModal(projectModal.el);
    if (editingQueue) finishQueueEdit();
    vscode.postMessage({ type: action === 'add' ? 'addProject' : 'manageProjects' });
  });
  function openProjectFolderEditor(folder = null) {
    const selected = new Set(folder ? folder.projectIds : []);
    projectFolderCreator.hidden = false;
    projectFolderCreator.innerHTML = `
      <div class="project-folder-creator-head">
        <input class="cs-field project-folder-name-input" type="text" maxlength="60" placeholder="Folder name (e.g. Work, Hardware…)" aria-label="Folder name">
        <select class="cs-select project-folder-parent" aria-label="Folder location"></select>
        <button type="button" class="cs-btn project-folder-save">${folder ? 'Save' : 'Create'}</button>
        <button type="button" class="cs-btn is-quiet project-folder-cancel">Cancel</button>
      </div>
      <div class="project-folder-picks" role="group" aria-label="Projects in folder"></div>
    `;
    const nameInput = projectFolderCreator.querySelector('.project-folder-name-input');
    const saveBtn = projectFolderCreator.querySelector('.project-folder-save');
    const cancelBtn = projectFolderCreator.querySelector('.project-folder-cancel');
    const picks = projectFolderCreator.querySelector('.project-folder-picks');
    nameInput.value = folder ? folder.name : '';
    // Where the folder lives: the top level, or inside any folder it may legally go in (never itself or its own subfolders).
    const parentSelect = projectFolderCreator.querySelector('.project-folder-parent');
    parentSelect.add(new Option('Top level', ''));
    for (const target of railProjectFolders) {
      if (folder ? !canMoveFolderTo(folder.id, target.id) && target.id !== folder.parentId : folderDepthOf(target.id) >= FOLDER_MAX_DEPTH) continue;
      parentSelect.add(new Option(`Inside ${folderPathLabel(target)}`, target.id));
    }
    parentSelect.value = folder?.parentId || '';
    const updateSave = () => { saveBtn.disabled = !nameInput.value.trim(); };
    updateSave();
    nameInput.addEventListener('input', updateSave);
    for (const project of railProjects) {
      const chip = document.createElement('label');
      chip.className = `project-folder-pick${selected.has(project.id) ? ' is-picked' : ''}`;
      chip.style.setProperty('--hue', projectHue(project.id));
      const box = document.createElement('input');
      box.type = 'checkbox'; box.checked = selected.has(project.id);
      box.addEventListener('change', () => {
        if (box.checked) selected.add(project.id); else selected.delete(project.id);
        chip.classList.toggle('is-picked', box.checked);
      });
      const text = document.createElement('span');
      text.textContent = project.name;
      chip.append(box, projectMark(project), text);
      picks.append(chip);
    }
    const closeEditor = () => { projectFolderCreator.hidden = true; projectFolderCreator.replaceChildren(); projectGalleryEditFolderId = null; };
    const commit = () => {
      const name = nameInput.value.trim();
      if (!name) return;
      const ids = [...selected];
      if (folder) {
        if (name !== folder.name) vscode.postMessage({ type: 'renameProjectFolder', id: folder.id, name });
        vscode.postMessage({ type: 'setFolderProjects', id: folder.id, projectIds: ids });
        if ((parentSelect.value || null) !== (folder.parentId || null)) vscode.postMessage({ type: 'setProjectFolderParent', id: folder.id, parentId: parentSelect.value || null });
      } else {
        vscode.postMessage({ type: 'createProjectFolder', name, projectIds: ids, ...(parentSelect.value ? { parentId: parentSelect.value } : {}) });
      }
      closeEditor();
    };
    saveBtn.addEventListener('click', commit);
    cancelBtn.addEventListener('click', closeEditor);
    nameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); commit(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeEditor(); }
    });
    nameInput.focus();
    nameInput.select();
  }
  projectModal.body.querySelector('[data-action="newFolder"]').addEventListener('click', () => {
    if (!projectFolderCreator.hidden && !projectGalleryEditFolderId) { projectFolderCreator.hidden = true; projectFolderCreator.replaceChildren(); return; }
    projectGalleryEditFolderId = null;
    openProjectFolderEditor(null);
  });
  let galleryEditing = false;
  function renderProjectGallery(focusAfter) {
    if (!projectModal || projectModal.el.hidden || document.hidden) return;
    if (!projectModal || galleryEditing) return; // a rename in progress keeps its field; its own save redraws
    const foldersWrap = projectModal.body.querySelector('.project-gallery-folders');
    const grid = projectModal.body.querySelector('.project-gallery');
    const focusId = focusAfter || document.activeElement.closest('.project-gallery-card')?.dataset.id;
    const focusSelector = focusAfter ? '.project-gallery-edit' : ['.project-gallery-pin', '.project-gallery-edit', '.project-gallery-remove'].find(selector => document.activeElement.matches(selector)) || '.project-gallery-open';
    const query = projectSearch.value.trim().toLocaleLowerCase();
    const projectById = new Map(railProjects.map((p) => [p.id, p]));
    if (projectGalleryEditFolderId) {
      const targetFolder = railProjectFolders.find((f) => f.id === projectGalleryEditFolderId);
      if (targetFolder && projectFolderCreator.hidden) openProjectFolderEditor(targetFolder);
    }
    projectModal.count.textContent = String(railProjects.length);
    const quota = projectModal.body.querySelector('.project-gallery-quota');
    quota.lastElementChild.textContent = `${railPinnedProjects.length} / 2`;
    quota.classList.toggle('is-full', railPinnedProjects.length >= 2);

    const buildProjectCard = (project, inFolder = null) => {
      const card = document.createElement('div'); card.className = 'project-gallery-card'; card.dataset.id = project.id;
      card.style.setProperty('--hue', projectHue(project.id));
      card.draggable = true;
      card.addEventListener('dragstart', (e) => {
        projectGalleryDragId = project.id;
        e.dataTransfer?.setData('text/x-clanker-project', project.id);
        card.classList.add('is-dragging');
      });
      card.addEventListener('dragend', () => {
        projectGalleryDragId = null;
        card.classList.remove('is-dragging');
        projectModal.body.querySelectorAll('.is-drop-target').forEach((el) => el.classList.remove('is-drop-target'));
      });
      const open = document.createElement('button'); open.type = 'button'; open.className = 'project-gallery-open';
      const active = project.id === railActiveProject;
      const sessions = railSessions.filter(session => session.projectId === project.id && session.state);
      const state = sessions.some(session => session.state === 'waiting') ? 'Needs input' : sessions.length || (busy && (railWorking || railActiveProject) === project.id) ? 'Running' : '';
      open.classList.toggle('is-active', active); if (active) open.setAttribute('aria-current', 'true');
      open.title = `${project.name}${project.root ? `\n${project.root}` : '\nPlanning project'}`;
      const name = document.createElement('span'); name.className = 'project-gallery-name'; name.textContent = project.name;
      const status = document.createElement('span'); status.className = 'project-gallery-status'; status.classList.toggle('is-running', Boolean(state));
      status.classList.toggle('is-waiting', state === 'Needs input');
      const chatCount = railSessions.filter(session => session.projectId === project.id).length;
      status.textContent = active ? `Current project${state ? ` · ${state}` : ''}` : state || (chatCount ? `${chatCount} chat${chatCount === 1 ? '' : 's'}` : (project.root ? 'Ready' : 'Planning project'));
      const text = document.createElement('span'); text.className = 'project-gallery-text'; text.append(name, status);
      open.append(projectMark(project), text);
      open.addEventListener('click', () => {
        closeModal(projectModal.el);
        railExpandedProjectIds.add(project.id);
        railUserCollapsedProjects.delete(project.id);
        if (inFolder) expandFolderChain(inFolder.id);
        saveRailTreeState();
        renderProjectList();
        if (!active) { if (editingQueue) finishQueueEdit(); vscode.postMessage({ type: 'openProject', projectId: project.id }); }
      });
      const pin = document.createElement('button'); pin.type = 'button'; pin.className = 'project-gallery-pin'; pin.innerHTML = PIN_SVG;
      const pinned = railPinnedProjects.includes(project.id);
      card.classList.toggle('is-pinned', pinned);
      pin.setAttribute('aria-pressed', String(pinned)); pin.setAttribute('aria-label', `${pinned ? 'Unpin' : 'Pin'} ${project.name}`);
      pin.disabled = !pinned && railPinnedProjects.length >= 2;
      pin.title = pin.disabled ? 'Unpin a favorite first' : `${pinned ? 'Unpin' : 'Pin'} ${project.name}`;
      pin.addEventListener('click', () => vscode.postMessage({ type: 'pinProject', projectId: project.id, pinned: !pinned }));
      // Rename and Remove appear when the row is hovered or focused, left of the pin. The chat's own project cannot be removed.
      const more = document.createElement('span'); more.className = 'project-gallery-more';
      const tool = (cls, icon, label) => { const button = document.createElement('button'); button.type = 'button'; button.className = `project-gallery-tool ${cls}`; button.innerHTML = icon; button.title = label; button.setAttribute('aria-label', label); more.append(button); return button; };
      const startGalleryRename = () => {
        const input = document.createElement('input');
        input.className = 'project-gallery-rename'; input.value = project.name; input.maxLength = 120; input.spellcheck = false;
        input.setAttribute('aria-label', 'Project name');
        let done = false;
        const finish = (save, refocus) => {
          if (done) return; done = true; galleryEditing = false;
          const next = input.value.trim();
          if (save && next && next !== project.name) { project.name = next; vscode.postMessage({ type: 'renameProject', projectId: project.id, name: next }); }
          renderProjectGallery(refocus ? project.id : undefined);
        };
        input.addEventListener('keydown', (key) => {
          if (key.key === 'Enter' || key.key === 'Escape') key.preventDefault(); // else Enter would also press the pencil focus returns to
          if (key.key === 'Enter') finish(true, true); else if (key.key === 'Escape') finish(false, true);
          key.stopPropagation();
        });
        input.addEventListener('blur', () => finish(true));
        galleryEditing = true; card.classList.add('is-editing'); card.append(input); input.focus(); input.select();
      };
      tool('project-gallery-edit', PENCIL_SVG, `Rename ${project.name}`).addEventListener('click', startGalleryRename);
      if (!active) tool('project-gallery-remove is-danger', TRASH_SVG, `Remove ${project.name} from Clanker`).addEventListener('click', () => vscode.postMessage({ type: 'removeProject', projectId: project.id }));
      card.addEventListener('contextmenu', (event) => {
        if (event.target?.tagName === 'INPUT') return;
        event.preventDefault();
        event.stopPropagation();
        showContextMenu(event.clientX, event.clientY, `Actions for ${project.name}`, buildProjectContextEntries(project, { active, startRename: startGalleryRename, inFolder }));
      });
      card.append(open, more, pin);
      return card;
    };

    const folderOfProject = new Map();
    // Folders nest: a card holds its subfolders' cards, then its own projects. A search keeps the whole path to every match.
    const memberProjects = (folder) => (folder.projectIds || []).map((id) => projectById.get(id)).filter(Boolean);
    const subFoldersOf = (folder) => railProjectFolders.filter((f) => f.parentId === folder.id);
    for (const folder of railProjectFolders) for (const m of memberProjects(folder)) folderOfProject.set(m.id, folder);
    const projectMatches = (p) => `${p.name} ${p.root || ''}`.toLocaleLowerCase().includes(query);
    const folderHasMatch = (folder) => !query || folder.name.toLocaleLowerCase().includes(query) || memberProjects(folder).some(projectMatches) || subFoldersOf(folder).some(folderHasMatch);
    const countProjectsDeep = (folder) => memberProjects(folder).length + subFoldersOf(folder).reduce((n, sub) => n + countProjectsDeep(sub), 0);
    const buildFolderCard = (folder, depth = 0) => {
      const members = memberProjects(folder);
      if (!folderHasMatch(folder)) return null;
      const nameMatches = !query || folder.name.toLocaleLowerCase().includes(query);
      const shownMembers = query && !nameMatches ? members.filter(projectMatches) : members;
      const subCards = subFoldersOf(folder).map((sub) => buildFolderCard(sub, depth + 1)).filter(Boolean);
      const box = document.createElement('div');
      box.className = `project-folder-card${folder.pinned ? ' is-pinned' : ''}${depth ? ' is-sub' : ''}`;
      box.dataset.folderId = folder.id;
      box.dataset.depth = String(depth);
      box.addEventListener('dragover', (e) => {
        if (!projectGalleryDragId) return;
        e.preventDefault(); e.stopPropagation();
        projectModal.body.querySelectorAll('.project-folder-card.is-drop-target').forEach((el) => el.classList.remove('is-drop-target'));
        box.classList.add('is-drop-target');
      });
      box.addEventListener('dragleave', (e) => { if (!box.contains(e.relatedTarget)) box.classList.remove('is-drop-target'); });
      box.addEventListener('drop', (e) => {
        if (!projectGalleryDragId) return;
        e.preventDefault(); e.stopPropagation();
        const pid = projectGalleryDragId;
        box.classList.remove('is-drop-target');
        vscode.postMessage({ type: 'setProjectFolder', projectId: pid, folderId: folder.id });
      });
      const head = document.createElement('div');
      head.className = 'project-folder-card-head';
      const thumb = document.createElement('span');
      thumb.className = 'project-folder-card-thumb';
      const deepMembers = (function collect(f) { return [...memberProjects(f), ...subFoldersOf(f).flatMap(collect)]; })(folder);
      thumb.append(projectFolderMiniGrid(deepMembers));
      const titleWrap = document.createElement('span');
      titleWrap.className = 'project-folder-card-title';
      const titleEl = document.createElement('strong');
      titleEl.textContent = folder.name;
      const countEl = document.createElement('span');
      const deepCount = countProjectsDeep(folder), subCount = subFoldersOf(folder).length;
      countEl.textContent = `${deepCount} project${deepCount === 1 ? '' : 's'}${subCount ? ` · ${subCount} folder${subCount === 1 ? '' : 's'}` : ''}`;
      titleWrap.append(titleEl, countEl);
      const actions = document.createElement('span');
      actions.className = 'project-folder-card-actions';
      const mkBtn = (icon, label, cls, onClick) => {
        const b = document.createElement('button');
        b.type = 'button'; b.className = `project-gallery-tool ${cls}`; b.innerHTML = icon; b.title = label; b.setAttribute('aria-label', label);
        b.addEventListener('click', (e) => { e.stopPropagation(); onClick(); });
        return b;
      };
      const pinBtn = mkBtn(PIN_SVG, `${folder.pinned ? 'Unpin' : 'Pin'} ${folder.name}`, `project-folder-pin${folder.pinned ? ' is-active' : ''}`, () => vscode.postMessage({ type: 'pinProjectFolder', id: folder.id, pinned: !folder.pinned }));
      pinBtn.setAttribute('aria-pressed', String(Boolean(folder.pinned)));
      actions.append(
        mkBtn(PENCIL_SVG, `Edit ${folder.name}`, '', () => { projectGalleryEditFolderId = folder.id; openProjectFolderEditor(folder); }),
        ...(folder.parentId ? [] : [pinBtn]), // only top-level folders pin
        mkBtn(TRASH_SVG, `Ungroup ${folder.name}`, 'is-danger', () => vscode.postMessage({ type: 'deleteProjectFolder', id: folder.id })),
      );
      head.append(thumb, titleWrap, actions);
      const body = document.createElement('div');
      body.className = 'project-folder-card-grid';
      if (subCards.length) body.append(...subCards);
      if (shownMembers.length) body.append(...shownMembers.map((p) => buildProjectCard(p, folder)));
      else if (!subCards.length) {
        const empty = document.createElement('p');
        empty.className = 'project-gallery-note';
        empty.textContent = 'Drag projects here or click Edit to add projects.';
        body.append(empty);
      }
      box.append(head, body);
      return box;
    };
    const folderNodes = railProjectFolders.filter((f) => !f.parentId).map((f) => buildFolderCard(f)).filter(Boolean);
    foldersWrap.replaceChildren(...folderNodes);
    foldersWrap.hidden = !folderNodes.length;

    const standalone = railProjects
      .filter((project) => !folderOfProject.has(project.id))
      .filter((project) => `${project.name} ${project.root || ''}`.toLocaleLowerCase().includes(query));
    grid.replaceChildren(...standalone.map((p) => buildProjectCard(p, null)));
    grid.ondragover = (e) => {
      if (!projectGalleryDragId || !folderOfProject.has(projectGalleryDragId)) return;
      e.preventDefault();
      grid.classList.add('is-drop-target');
    };
    grid.ondragleave = () => grid.classList.remove('is-drop-target');
    grid.ondrop = (e) => {
      if (!projectGalleryDragId || !folderOfProject.has(projectGalleryDragId)) return;
      e.preventDefault();
      const pid = projectGalleryDragId;
      grid.classList.remove('is-drop-target');
      vscode.postMessage({ type: 'setProjectFolder', projectId: pid, folderId: null });
    };
    if (!standalone.length && !folderNodes.length) {
      const empty = document.createElement('p');
      empty.className = 'project-gallery-note';
      empty.textContent = query ? 'No matching projects.' : 'Add a project to get started.';
      grid.append(empty);
    }
    if (focusId) [...projectModal.body.querySelectorAll('.project-gallery-card')].find(card => card.dataset.id === focusId)?.querySelector(focusSelector)?.focus();
  }
  function visibleControls(root, selector) {
    return [...root.querySelectorAll(selector)].filter(el => !el.matches(':disabled') && el.checkVisibility({ visibilityProperty: true }));
  }

  function navigateControls(event, items, { wrap = false } = {}) {
    const index = items.indexOf(event.target);
    if (index < 0) return false;
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    let next;
    if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    else if (!step) return false;
    else next = wrap ? (index + step + items.length) % items.length : Math.max(0, Math.min(items.length - 1, index + step));
    event.preventDefault();
    items[next].focus();
    return true;
  }

  function contextAtControl(control) {
    const rect = control.getBoundingClientRect();
    control.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, button: 2, clientX: rect.left, clientY: rect.bottom,
    }));
  }

  document.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.isComposing) return;
    const target = event.target;
    const open = document.querySelector('.fs-modal:not([hidden])');
    if (open && (open.contains(target) || target === document.body || target === document.documentElement)) {
      if (event.key === 'Escape' && !document.querySelector('.image-lightbox.is-open, .image-context-menu, .island-menu.is-open, .markup-editor.is-open, .history-folder-menu')) {
        event.preventDefault(); closeModal(open); return;
      }
      if (event.key === 'Tab') {
        const items = visibleControls(open, 'button, a[href], input, select, textarea, summary, [tabindex], iframe')
          .filter(el => el.tabIndex >= 0);
        const first = items[0], last = items.at(-1);
        if (!first || (event.shiftKey ? target === first || !items.includes(target) : target === last || !items.includes(target))) {
          event.preventDefault();
          (first ? (event.shiftKey ? last : first) : open.querySelector('.fs-modal-sheet'))?.focus();
        }
      }
    }
    if (target.closest?.('input, textarea, select, [contenteditable]')) return;
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      if (target.matches?.('.project-tile, .history-item, .turn-queue-text, .file-badge, .chat-image-stage') ||
          target.closest?.('.history-card, .history-folder-card, .project-gallery-card')) {
        event.preventDefault();
        const image = target.matches('.chat-image-stage') ? target.querySelector('img') : null;
        contextAtControl(image || target);
      }
    }
  });
  const railEntries = '.project-tile, .history-item';
  for (const list of [projectList, document.getElementById('historyList')]) {
    list?.addEventListener('keydown', event => {
      if (!event.defaultPrevented && !event.altKey && !event.ctrlKey && !event.metaKey && event.target.matches(railEntries)) {
        navigateControls(event, visibleControls(list, railEntries));
      }
    });
  }
  // P17-X: the exact catalog tier ("Claude Opus 5.5 High") when the task recorded one.
  function modelPill(model, modelId) {
    const isAuto = model === 'auto' || modelId === 'auto';
    const brand = isAuto ? 'auto' : model;
    const pill = document.createElement('span');
    pill.className = `model-pill model-${brand}`;
    pill.dataset.brand = brand;
    pill.innerHTML = isAuto ? autoIcon() : ((window.AGENT_ICONS && window.AGENT_ICONS[model]) || `<span class="dot dot-${model}"></span>`);
    const exact = !isAuto && modelId && (window.MODEL_CATALOG || []).find((entry) => entry.id === modelId);
    pill.append(isAuto ? 'Auto' : (exact ? exact.label : MODEL_LABELS[model] || model));
    return pill;
  }
  // P17-X: 24h unless the user picks '12h', or 'auto' (the editor language's own convention).
  const TIME_PREFS = window.TIME_PREFS || {};
  const TOOL_PREFS = { openFailed: false, ...(window.TOOL_PREFS || {}) }; // aiChatPanel.openFailedToolCards, kept current by the 'toolPrefs' message
  const HOUR_CYCLE = { '24h': 'h23', '12h': 'h12' }[TIME_PREFS.timeFormat || '24h'];
  const clockParts = (extra) => ({ ...extra, hour: '2-digit', minute: '2-digit', ...(HOUR_CYCLE ? { hourCycle: HOUR_CYCLE } : {}) });
  function formatWhen(iso) {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? '' : window.chatTime.formatDate(date, TIME_PREFS.locale, clockParts({ month: 'short', day: 'numeric' }));
  }
  function quotaForEntry(option, fallbackAgent) {
    const agent = option?.agent || fallbackAgent;
    if (!option) return lastQuotas[agent] || null;
    if (agent === 'gemini') {
      if (/argon/i.test(option.model || option.id || '')) return lastQuotas.antigravityArgon || lastQuotas.gemini || null;
      if ((option.company && option.company !== 'Google') || /^(?:gemini:)?(?:claude|gpt)-/i.test(option.id || option.model || '')) return lastQuotas.antigravityClaudeGpt || lastQuotas.gemini || null;
    }
    if (agent === 'claude' && option.brand === 'opus') return lastQuotas.opus || lastQuotas.claude || null;
    return lastQuotas[agent] || null;
  }
  function queuedTurnBlocked(entry) {
    const agent = optionFor(entry?.modelId)?.agent;
    if (!agent || agent === 'auto') return false;
    return !entry?.scheduled && schedulerTasks.some(task => task.status === 'pending' && task.chatId === currentChatId && task.model === agent
      && (agent !== 'gemini' || !task.modelId || !entry?.modelId || task.modelId === entry.modelId) && resetWaiting(task));
  }
  // When a task will actually fire: its fixed time, else its model's next quota reset.
  function fireTimeOf(task) {
    if (task.dispatchTrigger === 'fixed-time') return Date.parse(task.dispatchTime) || null;
    const saved = Date.parse(task.notBefore);
    if (saved > Date.now()) return saved;
    const quota = quotaForEntry(optionFor(task.modelId), task.model);
    const blocked = [quota, quota?.secondary].filter(window => window?.remaining === 0);
    if (blocked.length) {
      const resets = blocked.map(window => window.resetsAt * 1000);
      return resets.every(at => Number.isFinite(at) && at > Date.now()) ? Math.max(...resets) : null;
    }
    // An elapsed saved reset stays due once usage is back.
    if (Number.isFinite(saved)) return saved;
    const resetsAt = (task.resetWindow === '7d' ? quota?.secondary : quota)?.resetsAt;
    return typeof resetsAt === 'number' ? resetsAt * 1000 : null;
  }
  function resetWaiting(task) {
    const quota = quotaForEntry(optionFor(task?.modelId), task?.model);
    return task?.dispatchTrigger === 'quota-reset' && (Date.parse(task.notBefore) > Date.now() || quota?.remaining === 0 || quota?.secondary?.remaining === 0);
  }
  function resetLabel(task) {
    const at = fireTimeOf(task);
    return at && at > Date.now() ? `at reset · ${formatCountdown(at - Date.now())}` : resetWaiting(task) ? '—' : '';
  }
  // The time beside a scheduled row's clock. Reset-triggered rows display only the countdown to preserve prompt width;
  // hovering the timer explains "Fires at reset · <countdown>".
  function setWhenLabel(row, label) {
    const text = row.querySelector('.turn-queue-when-text');
    const [, rest] = /^at reset · (.+)$/.exec(label) || [];
    const shown = rest || label;
    const tip = rest ? `Fires at reset · ${rest}` : label === '—' ? 'Reset time unavailable' : label;
    if (text.textContent !== shown) text.textContent = shown;
    const when = text.parentElement;
    if (when.title !== tip) when.title = tip;
  }
  function scheduledLabel(task) {
    const repeat = task.recurrence ? `repeats every ${formatEvery(task.recurrence.everyMinutes)}, run ${task.recurrence.run} of ${task.recurrence.maxRuns}` : '';
    if (dueNow(task)) return repeat;
    const at = fireTimeOf(task);
    const when = task.dispatchTrigger === 'quota-reset' ? resetLabel(task) : at ? formatWhen(at) : '';
    return repeat && when ? `${when} \u00b7 ${repeat}` : when || repeat;
  }
  function formatEvery(minutes) {
    return minutes % 60 === 0 ? `${minutes / 60} h` : minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
  }
  // A scheduled prompt whose time has come only waits for its chat's turn: that is a queued prompt, not a third state.
  function dueNow(task) {
    return task.dispatchTrigger === 'quota-reset' ? !resetWaiting(task) && !(fireTimeOf(task) > Date.now()) : !(fireTimeOf(task) > Date.now());
  }
  let schedulerQueueLoaded = false;
  let isChatSwitching = false;
  let chatLoadingQueueCount = (() => {
    if (window.INITIAL_QUEUE_LOADING === null) return null;
    if (typeof window.INITIAL_QUEUE_LOADING === 'number') return Math.max(0, window.INITIAL_QUEUE_LOADING);
    try { return Math.min(3, Math.max(0, Number(vscode.getState()?.queueSkeletonCount) || 0)); } catch { return 0; }
  })();
  // Placeholder rows only for prompts known to be on their way. An unknown count (null) shows nothing: a "Loading prompts…" strip
  // that may turn out to hold no prompts at all is just noise.
  const loadingQueueCount = () => (chatLoadingQueueCount === null ? 0 : Math.min(3, Math.max(0, Number(chatLoadingQueueCount) || 0)));
  function persistQueueHint(count) {
    try {
      const next = Math.min(3, Math.max(0, count));
      const state = vscode.getState() || {};
      if ((state.queueSkeletonCount || 0) !== next) vscode.setState({ ...state, queueSkeletonCount: next });
    } catch {}
  }
  const hasScheduledPending = (excludeTaskId = '') => !isChatSwitching && scheduledHere().some((task) => task.id !== excludeTaskId);
  function turnQueueTitle() {
    if (!isChatSwitching && !queuePaused && !stickToEnd && startWait()?.label) return startWait().label;
    const loading = loadingQueueCount();
    const scheduled = isChatSwitching ? [] : scheduledHere();
    const queued = isChatSwitching ? [] : turnQueue;
    const due = scheduled.filter(dueNow).length, waiting = scheduled.length - due;
    const queuedLabel = queuePaused ? ' queued' : (busy || !waiting) ? ' queued · sends after this turn' : ' queued · waits in order';
    const parts = [queued.length + due && `${queued.length + due}${queuedLabel}`, waiting && `${waiting} scheduled`].filter(Boolean);
    if (queuePaused && parts.length) parts.push('paused');
    if (loading) parts.push(parts.length ? 'loading scheduled…' : (isChatSwitching ? 'Loading prompts…' : 'Loading scheduled prompts…'));
    return parts.join(' · ');
  }
  function formatCountdown(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return h ? `${h}h ${pad(m)}m ${pad(sec)}s` : m ? `${m}m ${pad(sec)}s` : `${sec}s`;
  }
  // The pill's countdown, one unit to a line (days, hours, minutes, seconds from the largest that is not zero), right-aligned
  // so the units stack in a column.
  function countdownLines(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    const parts = [[Math.floor(s / 86400), 'd'], [Math.floor((s % 86400) / 3600), 'h'], [Math.floor((s % 3600) / 60), 'm'], [s % 60, 's']];
    const first = parts.findIndex(([n]) => n > 0);
    return parts.slice(first < 0 ? 3 : first).map(([n, unit], i) => `${i === 0 ? n : String(n).padStart(2, '0')}${unit}`);
  }
  // FLIP: siblings glide to their new slots instead of jumping.
  function flip(container, mutate) {
    const items = [...container.children];
    const before = new Map(items.map((item) => [item, item.getBoundingClientRect().top]));
    mutate();
    for (const item of items) {
      const dy = before.get(item) - item.getBoundingClientRect().top;
      if (dy && !REDUCED_MOTION.matches) item.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 260, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' });
    }
  }

  // Queue manager
  const queueModal = createModal('queueModal', 'Scheduled Prompts');
  const queueBtn = document.getElementById('queueBtn');
  const queueBadge = document.getElementById('queueBadge');
  let schedulerTasks = [];
  const activeTasks = () => schedulerTasks.filter((task) => task.status === 'pending' || task.status === 'dispatched');
  const queueCountdown = document.getElementById('queueCountdown');
  const queueTip = queueBtn.querySelector('.round-btn-tip');
  let queueTick = null;
  let pulseOnShow = false;
  let queuePinned = false; // opened from the launcher's clock: it stays open (empty) when the queue drains
  // P17-X: a live 1s countdown to whichever task (any agent) fires first.
  function tickQueueCountdown() {
    const times = activeTasks().filter((task) => task.status === 'pending').map(fireTimeOf).filter(at => at > Date.now());
    const next = times.length ? Math.min(...times) : null;
    const lines = next ? countdownLines(next - Date.now()) : [];
    const key = lines.length;
    // one element per line; only the text changes each second
    if (queueCountdown.childElementCount !== key) queueCountdown.replaceChildren(...lines.map(() => document.createElement('span')));
    lines.forEach((text, i) => { const el = queueCountdown.children[i]; if (el.textContent !== text) el.textContent = text; });
    queueCountdown.title = next ? formatCountdown(next - Date.now()) : '';
    document.querySelectorAll('.turn-queue-item.is-scheduled').forEach((row) => { // the strip's own countdowns
      const task = schedulerTasks.find((item) => item.id === row.dataset.taskId);
      if (!task) return;
      renderQueueMark(row, true);
      setWhenLabel(row, scheduledLabel(task));
    });
    document.querySelectorAll('.turn-queue-item .is-primary').forEach(button => {
      const row = button.closest('.turn-queue-item'), entry = row.queueEntry;
      button.disabled = row.classList.contains('is-scheduled') ? resetWaiting(entry) : queuedTurnBlocked(entry);
    });
    document.querySelectorAll('.queue-card .queue-take[data-reset-send]').forEach(button => {
      button.disabled = resetWaiting(schedulerTasks.find(task => task.id === button.dataset.resetSend));
    });
    refreshQueueHeading();
    queueBtn.classList.toggle('is-pill', Boolean(next));
    renderSchedPill(); // refresh countdowns; close only when no chats remain
  }
  function renderQueueButton() {
    const count = activeTasks().length;
    queueBtn.classList.toggle('has-scheduled', count > 0);
    queueBtn.hidden = count === 0 && !queueBtn.closest('.launcher-actions');
    queueBadge.textContent = String(count);
    queueBadge.dataset.count = String(count);
    if (!queueBtn.classList.contains('is-sched-open')) queueBtn.title = `${count} scheduled prompt${count === 1 ? '' : 's'}`;
    tickQueueCountdown();
    if (count && !queueTick) queueTick = setInterval(tickQueueCountdown, 1000);
    if (!count && queueTick) { clearInterval(queueTick); queueTick = null; }
    if (!count && !queuePinned) closeModal(queueModal.el);
    if (count && pulseOnShow) { pulseOnShow = false; pulseQueueSaved(); }
  }
  // Persistence guarantee: pull the eye from the composer to the pill, confirm the disk write.
  function pulseQueueSaved() {
    if (!queueBtn.classList.contains('has-scheduled')) { pulseOnShow = true; return; } // the queue broadcast lands right after taskScheduled
    queueBtn.classList.remove('is-saved');
    void queueBtn.offsetWidth; // restart the animation
    queueBtn.classList.add('is-saved');
    clearTimeout(pulseQueueSaved.timer);
    pulseQueueSaved.timer = setTimeout(() => queueBtn.classList.remove('is-saved'), 1000);
  }
  function beginEdit(card, task) {
    const promptEl = card.querySelector('.queue-prompt');
    if (!promptEl || card.querySelector('textarea')) return;
    const area = document.createElement('textarea');
    area.className = 'queue-edit';
    area.value = task.prompt;
    const grow = () => { area.style.height = 'auto'; area.style.height = `${area.scrollHeight}px`; };
    let done = false;
    const finish = (save) => {
      if (done) return;
      done = true;
      const next = area.value.trim();
      if (save && next && next !== task.prompt) { task.prompt = next; vscode.postMessage({ type: 'editScheduledTask', taskId: task.id, prompt: next }); }
      promptEl.textContent = task.prompt;
      area.replaceWith(promptEl);
    };
    area.addEventListener('input', grow);
    area.addEventListener('blur', () => finish(true));
    area.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(false); }
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); finish(true); }
    });
    promptEl.replaceWith(area);
    grow();
    area.focus();
  }
  function renderQueue() {
    const tasks = activeTasks();
    queueModal.count.textContent = String(tasks.length);
    queueModal.body.replaceChildren();
    if (!tasks.length) {
      const empty = document.createElement('p');
      empty.className = 'fs-modal-empty';
      empty.textContent = 'No scheduled prompts.';
      queueModal.body.append(empty);
      return;
    }
    // P17-X: one bundle per agent (logo, next reset, its own numbering and reorder lane).
    for (const agent of ['auto', ...AGENT_IDS]) {
      const items = tasks.filter((task) => task.model === agent);
      if (!items.length) continue;
      const group = document.createElement('section');
      group.className = 'queue-group';
      const groupHead = document.createElement('header');
      groupHead.className = 'queue-group-head';
      groupHead.innerHTML = agent === 'auto' ? autoIcon() : (AGENT_ICONS[agent] || '');
      const name = document.createElement('span');
      name.className = 'queue-group-name';
      name.textContent = agent === 'auto' ? 'Auto' : (AGENT_NAMES[agent] || agent);
      const resetsAt = agent === 'auto' ? null : lastQuotas[agent]?.resetsAt;
      const reset = document.createElement('span');
      reset.className = 'queue-group-reset';
      reset.textContent = agent === 'auto' ? 'Chooses model when sent' : (typeof resetsAt === 'number' ? `Quota resets ${formatWhen(resetsAt * 1000)}` : '');
      groupHead.append(name, reset);
      const list = document.createElement('div');
      list.className = 'queue-list';
      items.forEach((task, index) => list.append(queueCard(task, index)));
      bindQueueReorder(list, agent);
      group.append(groupHead, list);
      queueModal.body.append(group);
    }
  }
  function queueCard(task, index) {
    const pending = task.status === 'pending';
    const card = document.createElement('article');
    card.className = `queue-card${pending ? '' : ' is-dispatched'}`;
    card.dataset.id = task.id;
    const head = document.createElement('div');
    head.className = 'queue-card-head';
    if (pending) {
      const handle = document.createElement('button');
      handle.type = 'button'; handle.className = 'queue-handle'; handle.title = 'Drag to reorder'; handle.innerHTML = HANDLE_SVG;
      handle.addEventListener('pointerdown', () => { card.draggable = true; });
      head.append(handle);
    }
    const position = document.createElement('span');
    position.className = 'queue-index';
    position.textContent = `#${index + 1}`;
    const when = document.createElement('time');
    when.className = 'queue-time';
    when.dateTime = task.createdAt || '';
    when.textContent = pending ? formatWhen(task.createdAt) : 'Dispatching\u2026';
    const remove = document.createElement('button');
    remove.type = 'button'; remove.className = 'queue-delete'; remove.innerHTML = `${TRASH_SVG}<span>Delete</span>`;
    remove.addEventListener('click', () => {
      card.classList.add('is-leaving');
      vscode.postMessage({ type: 'cancelScheduledTask', taskId: task.id });
    });
    // P17-Z: escape hatches for a long wait: send through Auto now, or take it back into the composer.
    const take = (icon, label, title, type) => {
      const btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'queue-delete queue-take'; btn.title = title; btn.innerHTML = `${icon}<span>${label}</span>`;
      if (type === 'dispatchNowWithAutoRoute') { btn.dataset.resetSend = task.id; btn.disabled = resetWaiting(task); }
      btn.addEventListener('click', () => { card.classList.add('is-leaving'); vscode.postMessage({ type, taskId: task.id }); closeModal(queueModal.el); });
      return btn;
    };
    head.append(position, modelPill(task.model, task.modelId), when);
    if (pending) { // a dispatched task is already running
      head.append(
        take(QUEUE_ICONS.send, 'Send Now', 'Send when this prompt is ready', 'dispatchNowWithAutoRoute'),
        take(QUEUE_ICONS.unschedule, 'Unschedule', 'Move back into the composer as an editable draft', 'unscheduleToComposer'),
        remove);
    }
    const promptEl = document.createElement('div');
    promptEl.className = 'queue-prompt';
    promptEl.textContent = task.prompt;
    if (pending) {
      promptEl.tabIndex = 0;
      promptEl.title = 'Click to edit';
      promptEl.addEventListener('click', () => beginEdit(card, task));
      promptEl.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); beginEdit(card, task); } });
    }
    card.append(head, promptEl);
    if (task.files?.length) card.append(queuedFilesBadge(task.files));
    return card;
  }
  // Drag-to-reorder within one agent's bundle; the store swaps only these tasks among their own slots.
  function bindQueueReorder(list, agent) {
    let dragging = null;
    list.addEventListener('dragstart', (event) => {
      dragging = event.target.closest('.queue-card');
      if (!dragging) return;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', dragging.dataset.id);
      requestAnimationFrame(() => dragging && dragging.classList.add('is-dragging'));
    });
    list.addEventListener('dragover', (event) => {
      if (!dragging) return;
      event.preventDefault();
      const siblings = [...list.querySelectorAll('.queue-card:not(.is-dispatched)')].filter((card) => card !== dragging);
      const after = siblings.find((card) => { const r = card.getBoundingClientRect(); return event.clientY < r.top + r.height / 2; });
      if ((after || null) === dragging.nextElementSibling || (!after && list.lastElementChild === dragging)) return;
      flip(list, () => list.insertBefore(dragging, after || null));
      list.querySelectorAll('.queue-index').forEach((el, i) => { el.textContent = `#${i + 1}`; });
    });
    list.addEventListener('dragend', () => {
      if (!dragging) return;
      dragging.classList.remove('is-dragging');
      dragging.draggable = false;
      dragging = null;
      const ids = [...list.querySelectorAll('.queue-card:not(.is-dispatched)')].map((card) => card.dataset.id);
      list.querySelectorAll('.queue-index').forEach((el, i) => { el.textContent = `#${i + 1}`; });
      const before = activeTasks().filter((task) => task.status === 'pending' && task.model === agent).map((task) => task.id);
      if (ids.join() !== before.join()) vscode.postMessage({ type: 'reorderScheduledTasks', ids });
    });
  }

  // Manage Chats: chats with an agent running (or run in the last five minutes) on top, history below.
  const historyModal = createModal('historyModal', 'Manage Chats');
  for (const [body, selector] of [
    [historyModal.body, '.history-card[tabindex="0"], .history-folder-head'],
    [projectModal.body, '.project-gallery-open'],
  ]) {
    body.addEventListener('keydown', event => {
      if (!event.defaultPrevented && !event.altKey && !event.ctrlKey && !event.metaKey && event.target.matches(selector)) {
        navigateControls(event, visibleControls(body, selector));
      }
    });
  }
  // Chat Settings: a popup like Manage Chats, opened from the launcher's gear. Its page is settings.js.
  const settingsModal = createModal('settingsModal', 'Settings');
  const shortcutsModal = createModal('shortcutsModal', 'Keyboard shortcuts');
  shortcutsModal.count.remove();
  function openShortcuts() {
    openModal(shortcutsModal);
    shortcutsModal.body.querySelector('button')?.focus();
  }
  function focusChatArea(area, selector, emptyMessage) {
    const target = area && visibleControls(area, selector)[0];
    if (target) target.focus();
    else showToast(emptyMessage);
  }
  const shortcuts = [
    ['C', 'Focus composer', () => promptInput.focus()],
    ['T', 'Focus transcript', () => transcriptEl.focus({ preventScroll: true })],
    ['J', 'Focus project list', () => focusChatArea(projectList, railEntries, 'Open the sidebar to focus projects.')],
    ['R', 'Focus recent chats', () => focusChatArea(document.getElementById('historyList'), '.history-item', 'No recent chats in the sidebar.')],
    ['Q', 'Focus prompt queue', () => focusChatArea(queueStrip, '.turn-queue-text', 'No prompts in this queue.')],
    ['N', 'New chat', () => newChatBtn?.click()],
    ['H', 'Manage chats', () => historyBtn?.click()],
    ['M', 'Choose model', () => openModelMenu()],
    ['A', 'Open tools and skills', () => openPlusMenu()],
    ['F', 'Find in chat', () => document.getElementById('findBtn')?.click()],
    ['P', 'Toggle Plan Mode', () => {
      setPlanMode(!planMode);
      showToast(planMode ? 'Plan Mode on' : 'Plan Mode off');
    }],
    ['S', 'Open Settings', () => window.CLANKER_OPEN_SETTINGS()],
  ];
  shortcutsModal.body.classList.add('cs', 'keyboard-shortcuts');
  const shortcutList = document.createElement('div');
  shortcutList.className = 'cs-card';
  for (const [key, name, run] of shortcuts) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'keyboard-shortcut-action';
    button.innerHTML = `<span>${name}</span><kbd>Alt+Shift+${key}</kbd>`;
    button.addEventListener('click', () => { closeModal(shortcutsModal.el); run(); });
    shortcutList.append(button);
  }
  shortcutList.addEventListener('keydown', event => {
    if (!event.altKey && !event.ctrlKey && !event.metaKey) navigateControls(event, [...shortcutList.children]);
  });
  const keyboardHints = document.createElement('p');
  keyboardHints.className = 'cs-desc keyboard-hints';
  keyboardHints.textContent = 'Tab and Shift+Tab move between controls. Arrow keys move within lists. Shift+F10 opens actions. In the prompt queue, Space selects, Shift+Arrow extends the selection, and Alt+Arrow moves a prompt.';
  const editorKeys = document.createElement('button');
  editorKeys.type = 'button';
  editorKeys.className = 'cs-btn is-quiet';
  editorKeys.textContent = 'Rebind editor commands';
  editorKeys.addEventListener('click', () => vscode.postMessage({ type: 'openClankerKeybindings' }));
  shortcutsModal.body.append(shortcutList, keyboardHints, editorKeys);
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.repeat || !event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey ||
        event.getModifierState('AltGraph')) return;
    if (event.code === 'Slash') {
      event.preventDefault();
      if (shortcutsModal.el.hidden) openShortcuts(); else closeModal(shortcutsModal.el);
      return;
    }
    if (document.querySelector('.fs-modal:not([hidden]), .image-lightbox.is-open, .image-context-menu, .island-menu.is-open, .markup-editor.is-open')) return;
    const command = shortcuts.find(([key]) => event.code === `Key${key}`);
    if (command) { event.preventDefault(); command[2](); }
  });
  const cliSetupModal = createModal('cliSetupModal', 'Clanker guide');
  // Logs: what went wrong (lib/log.js). Opened from Settings > General, or the "Show Logs" command. Its page is log-viewer.js.
  const logsModal = createModal('logsModal', 'Logs');
  var logViewer = window.initLogViewer ? window.initLogViewer({ vscode, modal: logsModal }) : null;
  function openLogs(level) { if (!logViewer) return; openModal(logsModal); logViewer.show(level); }
  let enabledSidebarControls = new Set(window.SIDEBAR_ENABLED || []);
  function setSidebarPin(id, enabled, before) {
    const next = [...enabledSidebarControls].filter(key => key !== id);
    if (enabled) {
      const index = next.indexOf(before);
      next.splice(index < 0 ? next.length : index, 0, id);
    }
    applySidebarControls(next);
    vscode.postMessage({ type: 'setSidebarControl', id, enabled, before });
  }
  function applySidebarControls(enabled) {
    enabledSidebarControls = new Set(enabled);
    contextualRail?.update();
    chatSettings.syncSidebarControls(enabled);
    railDock?.invalidate();
  }

  function mountContextualRail() {
    const rail = document.querySelector('.rail');
    const actions = rail?.querySelector('.launcher-actions');
    if (!actions) return null;
    const controls = (window.SIDEBAR_CONTROLS || []).flatMap(item => {
      const button = rail.querySelector(item.target);
      return button ? [{ ...item, button }] : [];
    });
    const byId = new Map(controls.map(item => [item.id, item]));
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'round-btn rail-more';
    more.setAttribute('aria-label', 'More sidebar actions');
    more.setAttribute('aria-controls', 'rail-actions-menu');
    more.setAttribute('aria-expanded', 'false');
    more.innerHTML = '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3" cy="8" r="1.15"/><circle cx="8" cy="8" r="1.15"/><circle cx="13" cy="8" r="1.15"/></svg><span class="round-btn-tip" aria-hidden="true">More actions</span>';
    const menu = document.createElement('div');
    menu.className = 'rail-actions-menu';
    menu.id = 'rail-actions-menu';
    menu.setAttribute('popover', 'auto');
    menu.setAttribute('role', 'group');
    menu.setAttribute('aria-label', 'Sidebar actions');
    more.popoverTargetElement = menu;
    const divider = document.createElement('span');
    divider.className = 'rail-context-divider';
    divider.hidden = true;
    divider.setAttribute('aria-hidden', 'true');
    actions.append(divider, more);
    document.body.append(menu);
    for (const { id, button } of controls) if (button.parentElement === actions) button.dataset.railAction = id;
    const items = controls.filter(({ button }) => button.parentElement === actions);
    const isContextual = ({ id, button }) => (
      (id === 'tree' && button.classList.contains('has-branches')) ||
      (id === 'feedback' && button.classList.contains('has-replies')) ||
      (id === 'refresh' && button.classList.contains('needs-refresh')) ||
      (id === 'updates' && button.classList.contains('has-update-list')) ||
      (id === 'scheduled' && button.classList.contains('has-scheduled'))
    );
    function showContext() {
      for (const item of controls) item.button.toggleAttribute('data-rail-disabled', !enabledSidebarControls.has(item.id) && !isContextual(item));
      const firstContext = items.find(item => !enabledSidebarControls.has(item.id) && isContextual(item));
      divider.hidden = !firstContext || !items.some(({ id }) => enabledSidebarControls.has(id));
      if (!divider.hidden && divider.nextElementSibling !== firstContext.button) actions.insertBefore(divider, firstContext.button);
      if (menu.matches(':popover-open')) positionMenu();
    }
    function positionMenu() {
      const rect = more.getBoundingClientRect();
      const beside = rect.left >= 236;
      menu.style.right = `${Math.max(8, innerWidth - (beside ? rect.left - 6 : rect.right))}px`;
      const below = rect.bottom + 5;
      const above = !beside && innerHeight - below < 180 && rect.top > innerHeight - below;
      menu.style.maxHeight = `${Math.max(0, beside ? innerHeight - 16 : above ? rect.top - 13 : innerHeight - below - 8)}px`;
      menu.style.top = above ? 'auto' : `${beside ? Math.max(8, Math.min(rect.top, innerHeight - menu.offsetHeight - 8)) : below}px`;
      menu.style.bottom = above ? `${innerHeight - rect.top + 5}px` : 'auto';
    }
    function renderMenu(focusId, part) {
      const pinned = [...enabledSidebarControls].map(id => byId.get(id)).filter(item => items.includes(item));
      const group = (title, entries, pinnedGroup) => {
        const section = document.createElement('section');
        section.dataset.railPinned = String(pinnedGroup);
        const heading = document.createElement('span');
        heading.className = 'rail-menu-heading';
        heading.textContent = title;
        section.append(heading);
        if (pinnedGroup && !entries.length) {
          const empty = document.createElement('span');
          empty.className = 'rail-menu-heading';
          empty.textContent = 'Drag an action here to pin it.';
          section.append(empty);
        }
        for (const { id, label, button } of entries) {
          const row = document.createElement('div');
          row.className = 'rail-menu-row';
          row.dataset.railAction = id;
          const invoke = document.createElement('button');
          invoke.type = 'button';
          invoke.className = 'rail-menu-action';
          const icon = button.querySelector(':scope > svg')?.cloneNode(true);
          if (icon) { icon.removeAttribute('class'); icon.setAttribute('aria-hidden', 'true'); invoke.append(icon); }
          invoke.append(document.createTextNode(label));
          if (button.hidden) invoke.setAttribute('aria-disabled', 'true');
          invoke.addEventListener('click', () => {
            if (suppressClick || button.hidden) return;
            menu.hidePopover();
            more.focus({ preventScroll: true });
            button.click();
          });
          const pin = document.createElement('button');
          pin.type = 'button';
          pin.className = 'rail-menu-pin';
          pin.textContent = pinnedGroup ? '−' : '+';
          pin.setAttribute('aria-label', `${pinnedGroup ? 'Unpin' : 'Pin'} ${label}`);
          pin.addEventListener('click', () => { if (!suppressClick) setSidebarPin(id, !pinnedGroup); });
          row.append(invoke, pin);
          section.append(row);
        }
        return section;
      };
      const hint = document.createElement('p');
      hint.className = 'rail-menu-hint';
      hint.textContent = 'Hold and drag to pin or reorder. Alt + ↑/↓ reorders pinned actions.';
      menu.replaceChildren(group('Pinned', pinned, true), group('More actions', items.filter(item => !pinned.includes(item)), false), hint);
      positionMenu();
      if (focusId) menu.querySelector(`[data-rail-action="${focusId}"] .${part || 'rail-menu-action'}`)?.focus({ preventScroll: true });
    }
    let drag = null, suppressClick = false;
    function finishDrag(event, drop = false) {
      if (!drag || drag.pointerId !== event.pointerId) return;
      clearTimeout(drag.timer);
      const { id, active } = drag;
      drag = null;
      menu.querySelector('.is-moving')?.classList.remove('is-moving');
      actions.classList.remove('is-drop-ready');
      if (active && drop) {
        const target = document.elementFromPoint(event.clientX, event.clientY);
        const before = target?.closest('[data-rail-action]')?.dataset.railAction;
        const pinnedArea = target?.closest('[data-rail-pinned]')?.dataset.railPinned;
        if (before !== id) {
          if (target?.closest('.launcher-actions') || pinnedArea === 'true') {
            const beforeId = enabledSidebarControls.has(before) ? before : undefined;
            setSidebarPin(id, true, beforeId);
          } else if (pinnedArea === 'false') setSidebarPin(id, false);
        }
      }
      if (active) { suppressClick = true; setTimeout(() => { suppressClick = false; }, 0); }
    }
    let keyboardOpen = false;
    more.addEventListener('click', event => {
      if (menu.matches(':popover-open')) return;
      keyboardOpen = event.detail === 0;
      renderMenu();
    });
    menu.addEventListener('toggle', event => {
      const open = event.newState === 'open';
      more.setAttribute('aria-expanded', String(open));
      if (open) {
        positionMenu();
        if (keyboardOpen) menu.querySelector('.rail-menu-action:not([aria-disabled="true"])')?.focus({ preventScroll: true });
      } else if (drag) {
        finishDrag({ pointerId: drag.pointerId });
      }
    });
    window.addEventListener('resize', () => { if (menu.matches(':popover-open')) positionMenu(); });
    menu.addEventListener('pointerdown', event => {
      const row = event.target.closest('.rail-menu-row');
      if (!row || event.button !== 0 || drag) return;
      drag = { id: row.dataset.railAction, pointerId: event.pointerId, x: event.clientX, y: event.clientY };
      drag.timer = setTimeout(() => {
        drag.active = true;
        row.classList.add('is-moving');
        actions.classList.add('is-drop-ready');
        menu.setPointerCapture(event.pointerId);
      }, 260);
    });
    window.addEventListener('pointermove', event => {
      if (drag && !drag.active && event.pointerId === drag.pointerId && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) > 8) finishDrag(event);
    });
    window.addEventListener('pointerup', event => finishDrag(event, true));
    window.addEventListener('pointercancel', event => finishDrag(event));
    menu.addEventListener('keydown', event => {
      const id = event.target.closest('[data-rail-action]')?.dataset.railAction;
      if (!enabledSidebarControls.has(id) || !event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
      const order = [...enabledSidebarControls].filter(key => items.includes(byId.get(key)));
      const index = order.indexOf(id);
      const up = event.key === 'ArrowUp';
      if (index + (up ? -1 : 1) < 0 || index + (up ? -1 : 1) >= order.length) return;
      event.preventDefault();
      setSidebarPin(id, true, order[index + (up ? -1 : 2)]);
    });
    const refresh = byId.get('refresh')?.button;
    window.addEventListener('error', event => {
      if (event instanceof ErrorEvent) refresh?.classList.add('needs-refresh');
    });
    window.addEventListener('message', ({ data }) => {
      if (data?.type === 'sidebarRefreshed') refresh?.classList.remove('needs-refresh');
    });
    const observer = new MutationObserver(showContext);
    for (const { id, button } of items) {
      if (id === 'scheduled' || id === 'updates') button.hidden = false;
      observer.observe(button, { attributes: true, attributeFilter: ['class', 'hidden'] });
    }
    return { update() {
      const order = [...enabledSidebarControls].map(id => byId.get(id)).filter(item => items.includes(item));
      order.push(...items.filter(item => !order.includes(item)));
      for (const item of order) actions.insertBefore(item.button, more);
      showContext();
      if (menu.matches(':popover-open')) {
        const focused = document.activeElement;
        renderMenu(focused.closest('[data-rail-action]')?.dataset.railAction, focused.className);
      }
    } };
  }
  const chatSettings = window.initChatSettings({
    vscode,
    body: settingsModal.body,
    onOpenSetupGuide: () => {
      closeModal(settingsModal.el);
      openModal(cliSetupModal);
      cliSetup.show();
      vscode.postMessage({ type: 'requestCliConnections' });
    },
    onOpenLogs: () => openLogs(),
    onOpenShortcuts: openShortcuts,
    onSidebarTab: setSidebarPreview,
    onSidebarControl: setSidebarPin,
  });
  const contextualRail = mountContextualRail();
  applySidebarControls([...enabledSidebarControls]);
  window.CLANKER_OPEN_SETTINGS = (tab = 'look', selector = '') => {
    document.querySelector('.image-lightbox .image-lightbox-close')?.click();
    if (settingsModal.el.hidden) openModal(settingsModal);
    vscode.postMessage({ type: 'requestFleet' });
    chatSettings.showTab(tab);
    if (selector) {
      const row = settingsModal.body.querySelector(selector)?.closest('.cs-row');
      if (row) {
        row.scrollIntoView({ block: 'center', behavior: REDUCED_MOTION.matches ? 'instant' : 'smooth' });
        row.classList.remove('cs-search-target');
        void row.offsetWidth;
        row.classList.add('cs-search-target');
        setTimeout(() => row.classList.remove('cs-search-target'), 2200);
      }
    }
  };
  window.addEventListener('cad-up-axis-save', (ev) => {
    const axis = ev.detail?.axis;
    if (axis !== 'x' && axis !== 'y' && axis !== 'z') return;
    window.CAD_UP_AXIS = axis;
    window.dispatchEvent(new CustomEvent('cad-up-axis-changed', { detail: { axis } }));
    vscode.postMessage({ type: 'setCadUpAxis', axis });
  });
  vscode.postMessage({ type: 'requestApiValue' });
  // ---------- Send feedback: report a bug or request a feature (media/feedback.js, lib/feedback.js) ----------
  const feedbackModal = createModal('feedbackModal', 'Send feedback');
  const feedback = window.initFeedback({ vscode, body: feedbackModal.body });
  const feedbackBtn = document.getElementById('feedbackBtn');
  const feedbackBadge = document.createElement('span');
  feedbackBadge.className = 'rail-reply-badge';
  feedbackBadge.setAttribute('aria-hidden', 'true');
  feedbackBadge.hidden = true;
  document.querySelector('.rail #feedbackBtn')?.append(feedbackBadge);
  let unreadFeedback = 0;
  function showFeedbackReplies(reports) {
    if (!Array.isArray(reports)) return;
    unreadFeedback = reports.filter(report => report.lastReplyId > (report.seenReplyId || 0)).length;
    feedbackBadge.textContent = String(unreadFeedback);
    feedbackBadge.hidden = !unreadFeedback;
    feedbackBtn?.classList.toggle('has-replies', Boolean(unreadFeedback));
    const label = unreadFeedback ? `Feedback · ${unreadFeedback} ${unreadFeedback === 1 ? 'report has a new reply' : 'reports have new replies'}` : 'Send feedback';
    feedbackBtn?.setAttribute('aria-label', label);
    const tip = feedbackBtn?.querySelector('.round-btn-tip');
    if (tip) tip.textContent = unreadFeedback ? 'New feedback replies' : 'Feedback';
  }
  function openFeedback(kind) { openModal(feedbackModal); feedback.show(kind); }
  feedbackBtn?.addEventListener('click', () => { if (toggleModal(feedbackModal)) feedback.show(unreadFeedback ? 'reports' : undefined); });
  const loopsModal = createModal('loopsModal', 'Loops');
  loopsModal.body.classList.add('cs');
  const loopsBtn = document.getElementById('loopsBtn');
  const loopElapsed = document.getElementById('loopElapsed');
  let loopState = null, loopWasActive = false, loopFinishedUntil = 0, loopFinishedLabel = '', loopTick = null;
  function tickLoopElapsed() {
    const activeIds = loopState?.activeRunIds || (loopState?.activeRunId ? [loopState.activeRunId] : []);
    const jobs = (loopState?.jobs || []).filter(job => job.enabled || loopState.runs.some(run => run.jobId === job.id && activeIds.includes(run.id)));
    const active = jobs.length > 0 || activeIds.length > 0;
    if (active) {
      const starts = jobs.map(job => job.startedAt || loopState.runs.find(run => run.jobId === job.id && run.status !== 'skipped')?.startedAt || job.createdAt);
      starts.push(...loopState.runs.filter(run => activeIds.includes(run.id)).map(run => run.startedAt));
      const started = Math.min(...starts.filter(Number.isFinite));
      const seconds = Math.max(0, Math.floor((Date.now() - (Number.isFinite(started) ? started : Date.now())) / 1000));
      const hours = Math.floor(seconds / 3600), minutes = Math.floor(seconds / 60) % 60;
      loopElapsed.textContent = hours ? `${hours}h ${minutes}m` : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
      loopsBtn.title = `${jobs.length || activeIds.length} loop${(jobs.length || activeIds.length) === 1 ? '' : 's'} active · ${loopElapsed.textContent} elapsed`;
      loopFinishedUntil = 0;
    } else {
      if (loopWasActive) {
        loopFinishedUntil = Date.now() + 6000;
        const last = (loopState.jobs || []).filter(job => job.startedAt || loopState.runs.some(run => run.jobId === job.id)).at(-1);
        loopFinishedLabel = /paused|no new source/i.test(last?.reason || '') ? 'Paused' : /finished|limit reached|expired/i.test(last?.reason || '') ? 'Done' : 'Stopped';
      }
      loopElapsed.textContent = Date.now() < loopFinishedUntil ? loopFinishedLabel : '';
      loopsBtn.title = loopElapsed.textContent ? `Loops · ${loopElapsed.textContent}` : 'Loops';
    }
    loopWasActive = active;
    loopsBtn.classList.toggle('is-pill', Boolean(loopElapsed.textContent));
    loopsBtn.classList.toggle('is-running', active);
    loopsBtn.classList.toggle('is-finished', !active && Boolean(loopElapsed.textContent));
    if (!active && !loopElapsed.textContent) { clearInterval(loopTick); loopTick = null; }
  }
  const investigations = window.initInvestigations({ vscode, root: loopsModal.body, onState: state => {
    loopState = state; tickLoopElapsed();
    if ((loopWasActive || loopFinishedUntil > Date.now()) && !loopTick) loopTick = setInterval(tickLoopElapsed, 1000);
  } });
  function openLoops() { openModal(loopsModal); investigations.show(); }
  loopsBtn.addEventListener('click', () => { if (toggleModal(loopsModal)) investigations.show(); });
  investigations.watch();
  const treeModal = createModal('treeModal', 'Versions and history');
  const treeBtn = document.getElementById('treeBtn');
  const treeBadge = document.getElementById('treeBadge');
  let currentChatBranchCount = 1;
  function updateTreeBadge(count) {
    const n = Math.max(1, Number(count) || 1);
    currentChatBranchCount = n;
    if (treeBadge) {
      treeBadge.textContent = n > 1 ? String(n) : '';
      treeBadge.hidden = n <= 1;
    }
    if (treeBtn) {
      treeBtn.classList.toggle('has-branches', n > 1);
      treeBtn.setAttribute('aria-label', n > 1 ? `Versions and branch tree (${n} branches)` : 'Versions and branch tree');
      const tip = treeBtn.querySelector('.round-btn-tip');
      if (tip) tip.textContent = n > 1 ? `Tree (${n})` : 'Tree';
    }
  }
  const gitTree = window.initGitTree ? window.initGitTree({
    vscode,
    root: treeModal.body,
    onClose: () => closeModal(treeModal.el),
    onSummary: (label) => { treeModal.count.textContent = label || ''; },
  }) : null;
  function openBranchTree(chatId = currentChatId) {
    if (!gitTree) return;
    if (treeModal.el.hidden) openModal(treeModal);
    gitTree.show({ tab: 'family', focusChatId: chatId || currentChatId });
  }
  window.openClankerBranchTree = openBranchTree;
  if (treeBtn && gitTree) {
    treeBtn.addEventListener('click', () => {
      if (toggleModal(treeModal)) {
        gitTree.show(currentChatBranchCount > 1 ? { tab: 'family', focusChatId: currentChatId } : { tab: 'all' });
      }
    });
  }
  const cliSetup = window.initCliSetup({
    vscode,
    body: cliSetupModal.body,
    onModelsStep: container => chatSettings.mountModelPicker(container),
    onServicesStep: container => chatSettings.mountAuxiliaryModels(container),
    renderMessage: buildMessageBody,
    renderExampleEdit(host) {
      return appendToolCard({
        host, name: 'Edit', command: 'welcome.md', done: true, previewOnly: true,
        diff: '-Your project starts here.\n+A little hello from your new workspace.',
      });
    },
    onClose: () => closeModal(cliSetupModal.el),
    onOpenSettings: (tab) => {
      closeModal(cliSetupModal.el);
      openModal(settingsModal);
      vscode.postMessage({ type: 'requestFleet' });
      if (tab) chatSettings.showTab(tab);
    },
    onStartOnboardingChat: () => {
      closeModal(cliSetupModal.el);
      const guidePrompt = 'Help me finish setting up Clanker Controller for my machine. Walk me through checking my connected CLIs (including GitHub Copilot in `ai-chat-panel/lib/providers/copilot.js` and `docs/adding-a-provider.md`), favorite models, projects, scheduling, voice dictation, and Auto routing. Explain optional editor integration and CLI background settings, and ask before enabling them.';
      promptInput.value = guidePrompt;
      autoGrow();
      renderComposerState();
      promptInput.focus();
    },
  });
  let cliSetupSeen = false;
  let currentChatId = null;

  // ---------- Auto-Verify ----------
  // A standing switch, not a one-shot, and it lives in the model menu (renderModelMenu): while on, every turn of every
  // model also tells the agent to run the project's checks (the aiChatPanel.verifyCommand setting, or its own test
  // script) after it changes files, and fix what fails. The agent's own shell tool does the running; this only asks.
  let autoVerify = Boolean(vscode.getState()?.autoVerify);
  let modelPromptIds = new Set(); // models that carry a prompt of the user's own (Settings > Models); the menu marks them
  let verifyCommand = ''; // the pinned check (aiChatPanel.verifyCommand), told by the host; empty: the agent finds the project's own
  // The switch in the menu says what will run (the host knows the setting); /verify <command> sets it without opening Settings.
  function setAutoVerify(on) {
    autoVerify = on;
    try { vscode.setState({ ...(vscode.getState() || {}), autoVerify }); } catch {}
    renderVerify();
    if (on) vscode.postMessage({ type: 'verifyInfo' });
  }
  if (autoVerify) vscode.postMessage({ type: 'verifyInfo' });

  // Routing is one picker choice. The host retains its mode API for Settings and Visor.
  let routingMode = 'manual';
  let routingConnected = { cloudflare: false, groq: false };

  // ---------- P16-J: inline schedule toggle ----------
  // One input, not two: the composer's clock button arms "schedule instead
  // of send" for the next submit (Enter or the send arrow), queued for the
  // active model's next quota reset.
  let scheduleTitle = 'Schedule the next message: click to choose when (usage reset, timer or calendar)'; // the tooltip without the time
  const scheduleBtn = document.createElement('button');
  scheduleBtn.type = 'button'; scheduleBtn.id = 'scheduleBtn'; scheduleBtn.className = 'composer-icon-btn schedule-toggle';
  scheduleBtn.setAttribute('aria-pressed', 'false');
  // The clock wears the icon of its mode (schedule-timer.css picks one by data-mode): off, usage reset (a usage ring
  // turning back to the start, as in the sidebar), timer, calendar.
  const scheduleIcon = (name, paths) => `<svg class="sc-ico sc-ico-${name}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
  scheduleBtn.innerHTML = scheduleIcon('off', '<circle cx="8" cy="8.5" r="5.5"/><path d="M8 5.5v3l2 1.2"/>')
    + scheduleIcon('reset', '<path d="M13 8a5 5 0 1 1-1.6-3.7"/><path d="M13 2.75v2.5h-2.5"/><circle cx="8" cy="8" r="1.1" fill="currentColor" stroke="none"/>')
    + scheduleIcon('timer', '<circle cx="8" cy="9" r="5"/><path d="M8 6.5V9l1.6 1M6.5 2h3"/>')
    + scheduleIcon('calendar', '<rect x="2.5" y="3.5" width="11" height="10" rx="2.5"/><path d="M2.5 7h11M5.5 2v3M10.5 2v3"/>');
  scheduleBtn.dataset.mode = 'off';
  micWrap.before(scheduleBtn); // with the other pinnable tools; the pins decide whether and where it shows
  // Hovering the clock opens the timer pill (schedule-timer.js); picking a time arms scheduling for it.
  const scheduleTime = document.createElement('span');
  scheduleTime.className = 'schedule-time';
  scheduleBtn.append(scheduleTime);
  const scheduleMenu = createIslandMenu('schedule-menu', 'Schedule');
  scheduleMenu.setAttribute('role', 'dialog');
  const scheduleTimer = window.initScheduleTimer({
    button: scheduleBtn,
    composer: document.querySelector('.composer'),
    // The picker is a menu on the composer's upper glass slab, like the model and permission menus (createIslandMenu).
    menu: scheduleMenu,
    placeMenu: (centerX) => placeIslandMenu(scheduleMenu, centerX, 248, { align: 'right' }),
    setMenuOpen: (open) => {
      if (open) { closeMentionMenu(); closeSlashMenu(); closeModelMenu(); closePermMenu(); closePlusMenu(); }
      setIslandMenuOpen(scheduleMenu, open);
    },
    preferred: window.SCHEDULE_MODE, // the mode the last scheduled prompt used (saved by the host)
    // The chosen model's two limits, for the usage-reset mode: what it waits for and when that comes.
    usage: () => {
      const quota = quotaForEntry(activeAgent === 'auto' ? null : optionFor(activeModelId), scheduleModel());
      return { windows: [
        { key: '5h', name: '5h', remaining: quota?.remaining ?? null, resetsAt: quota?.resetsAt ?? null },
        { key: '7d', name: '7d', remaining: quota?.secondary?.remaining ?? null, resetsAt: quota?.secondary?.resetsAt ?? null },
      ] };
    },
    onChange: (nextMode = scheduleTimer.mode) => {
      scheduleChoice = nextMode !== null;
      if (editingQueue) editingQueue.scheduleTouched = true;
      refreshScheduleDefault();
      renderComposerState();
      if (nextMode === null) promptInput.focus();
    },
  });
  const countdownClock = (ms) => {
    const s = Math.max(0, Math.ceil(ms / 1000));
    const pad = (n) => String(n).padStart(2, '0');
    return s >= 3600 ? `${Math.floor(s / 3600)}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}` : `${Math.floor(s / 60)}:${pad(s % 60)}`;
  };
  // Beside its icon the clock shows only what scheduling mode is active for the message currently being composed
  // (reset countdown, timer delay, or calendar date/time); when off, already-sent prompts do not echo here.
  let scheduleTimeTick = 0;
  function syncScheduleTimeTick() {
    const active = Boolean(scheduleTimer.mode) && !document.hidden && !document.documentElement.hasAttribute('data-webview-hidden');
    if (active && !scheduleTimeTick) scheduleTimeTick = setInterval(renderScheduleTime, 1000);
    else if (!active && scheduleTimeTick) { clearInterval(scheduleTimeTick); scheduleTimeTick = 0; }
  }
  function renderScheduleTime() {
    let text = '';
    if (scheduleTimer.mode) {
      text = scheduleTimer.short();
      if (!text && scheduleTimer.mode === 'reset' && editingQueue?.taskId && !editingQueue.scheduleTouched && editingQueue.notBefore > Date.now()) {
        text = countdownClock(editingQueue.notBefore - Date.now());
      }
    }
    if (scheduleTime.textContent !== text) scheduleTime.textContent = text;
    scheduleBtn.classList.toggle('has-time', Boolean(text));
    // On a narrow composer the time is not drawn beside the icon (style.css fit-time), so the tooltip carries it.
    const title = text ? `${text} · ${scheduleTitle}` : scheduleTitle;
    if (scheduleBtn.title !== title) scheduleBtn.title = title;
    syncScheduleTimeTick();
  }
  document.addEventListener('clanker-webview-visibility', () => {
    if (!document.hidden && !document.documentElement.hasAttribute('data-webview-hidden') && scheduleTimer.mode) renderScheduleTime();
    else syncScheduleTimeTick();
  });

  const AGENT_LABELS = AGENT_NAMES;
  const DEFAULT_PLACEHOLDER = promptInput.placeholder;
  function defaultComposerPlaceholder() {
    const active = railProjects.find((item) => item.id === railActiveProject);
    return active?.name ? `Ask anything in ${active.name}, @ to mention, / for actions` : DEFAULT_PLACEHOLDER;
  }
  function syncComposerPlaceholder() {
    if (!scheduleArmed) promptInput.placeholder = defaultComposerPlaceholder();
  }
  let editingQueue = null;
  let scheduleArmed = false;
  let pendingScheduleLabel = null;
  let pendingScheduleWhen = '';
  // Declared before selectModel() first runs at startup: lastReplyAgent() reads it.
  let turnRoutedAgent = null; // who ran the current turn (set by 'routing')
  // 'auto' has no quota of its own to wait for; scheduling needs a real model.
  // The picked provider; on Auto, whoever answered last in this chat (a "continue" must reach the same agent).
  function lastReplyAgent() {
    const agent = turnRoutedAgent || [...transcriptEl.querySelectorAll('.msg-assistant[data-agent], [data-agent]')].pop()?.dataset.agent;
    return AGENT_IDS.includes(agent) ? agent : null;
  }
  function scheduleModel() { return activeAgent === 'auto' ? lastReplyAgent() || 'claude' : activeAgent; }
  function setScheduleArmed(armed, { outOfUsage = false } = {}) {
    scheduleArmed = armed;
    // Armed with no mode yet (turned on by the model being out of usage): the usage reset is what that means.
    if (armed && !scheduleTimer.mode) scheduleTimer.select('reset');
    else if (!armed && scheduleTimer.mode) scheduleTimer.clear();
    scheduleBtn.classList.toggle('is-scheduled', armed);
    scheduleBtn.setAttribute('aria-pressed', String(armed));
    const modeName = { reset: 'when the usage resets', timer: 'after a delay', calendar: 'at a chosen day and time' }[scheduleTimer.mode];
    scheduleTitle = armed && outOfUsage
      ? `${AGENT_LABELS[scheduleModel()]} is out of usage, so messages are scheduled for its reset. Click to change how, or to send now.`
      : armed ? `The next message is scheduled ${modeName}. Click for the next mode: usage reset, timer, calendar, off.` : 'Schedule the next message: click to choose when (usage reset, timer or calendar)';
    document.querySelector('.composer').classList.toggle('is-scheduled', armed);
    promptInput.placeholder = armed
      ? `Click to type a prompt for ${activeAgent === 'auto' ? 'Auto' : AGENT_LABELS[scheduleModel()]}. It sends ${scheduleTimer.describe() || 'when quota resets'}\u2026`
      : defaultComposerPlaceholder();
    renderScheduleTime();
  }

  // With the chat's model out of usage, scheduling is on by default, so a run of prompts can be queued
  // without pressing the clock each time. Out of usage: the quota feed shows nothing left, or the
  // model just answered with a usage-limit message; a normal reply from it clears that again.
  // The clock still overrides (send anyway, or schedule while usage is left) until the model or chat changes.
  const limitHitAgents = new Set();
  let scheduleChoice = null; // the clock's own pick; null follows the model's usage
  function activeModelOption() { return activeAgent === 'auto' ? null : optionFor(activeModelId); }
  function limitScope(agent, modelId) { return agent === 'gemini' && modelId ? `gemini:${modelId}` : agent; }
  function modelIdForLabel(agent, label) {
    return (label && [...MODEL_OPTIONS, ...availableModels].find((option) => option.agent === agent && option.label === label)?.id) || null;
  }
  function isOutOfUsage(agent, option = activeModelOption()) {
    const quota = quotaForEntry(option, agent);
    const scope = limitScope(agent, option?.id);
    const hit = limitHitAgents.has(agent) || (scope !== agent && limitHitAgents.has(scope));
    return hit || (typeof quota?.remaining === 'number' && quota.remaining < 1);
  }
  /** The usage display shows real room left for this provider (a few percent, not a rounding leftover). */
  function hasHeadroom(agent, option = null) {
    const remaining = quotaForEntry(option, agent)?.remaining;
    return typeof remaining === 'number' && remaining >= 5;
  }
  // A reply that *is* the CLI's limit notice (one or two short lines), not an answer that happens to
  // talk about limits: those used to match too, and put "Continue when … resets" under normal replies.
  const { isLimitNotice, LIMIT_RE, limitActive } = window.limitNotice; // limit-notice.js, shared with the extension
  function refreshScheduleDefault() {
    const outOfUsage = activeAgent === 'auto' ? false : isOutOfUsage(scheduleModel());
    setScheduleArmed(scheduleChoice ?? outOfUsage, { outOfUsage: scheduleChoice === null && outOfUsage });
  }
  // Each click is the next mode: the one last used, the other two in turn, then off (send as usual).
  scheduleBtn.addEventListener('click', () => { scheduleChoice = scheduleTimer.advance() !== null; if (editingQueue) editingQueue.scheduleTouched = true; refreshScheduleDefault(); promptInput.focus(); });
  setScheduleArmed(false);

  function schedulePrompt(text, queuedEdit = null, promptTitle = draftQueueTitle(text, queuedEdit?.turn)) {
    const selectedId = pendingModelId || activeModelId;
    const isAuto = activeAgent === 'auto' || selectedId === 'auto';
    const model = isAuto ? 'auto' : scheduleModel();
    pendingScheduleLabel = isAuto ? 'Auto' : AGENT_LABELS[model];
    pendingScheduleWhen = scheduleTimer.describe();
    const modelId = isAuto ? 'auto' : (activeAgent === model ? activeModelId : undefined);
    // Timer and calendar make a fixed-time task (a delay counts from this send); the usage reset waits for the limit chosen.
    const at = scheduleTimer.resolve();
    const trigger = at
      ? { dispatchTrigger: 'fixed-time', dispatchTime: new Date(at).toISOString() }
      : { dispatchTrigger: 'quota-reset', resetWindow: scheduleTimer.resetWindow, ...(isAuto ? { resetAgent: scheduleModel() } : {}) };
    // The mode this used is what the next click from "off" starts with, here and after a restart.
    scheduleTimer.setPreferred(scheduleTimer.mode);
    vscode.postMessage({ type: 'scheduleMode', mode: scheduleTimer.mode });
    // resumeHere: it fires into this chat, with its context, not a fresh headless one.
    const task = { model, modelId, prompt: text, promptTitle, ...trigger, resumeHere: true };
    if (queuedEdit) queueAction('scheduleQueuedTurn', { chatId: queuedEdit.chatId, id: queuedEdit.turn.id, task, turn: { ...queuedEdit.turn, text, modelId: selectedId, attachments: attachments.map(file => file.path) } });
    else vscode.postMessage({ type: 'scheduleTask', task, attachments: attachments.map((attachment) => attachment.path) });
  }

  // "Scheduled" confirmation: a bud of the composer pill (Dynamic Island), readable for a while,
  // held while hovered, then it sinks back into the pill.
  const CLOCK_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8.5" r="5.75"/><path d="M8 5.5v3.2l2.1 1.3"/></svg>';
  const scheduleBud = document.createElement('div');
  scheduleBud.className = 'schedule-bud island-bud';
  scheduleBud.setAttribute('role', 'status');
  scheduleBud.hidden = true;
  document.querySelector('.compose-row').insertBefore(scheduleBud, document.querySelector('.compose-row > .composer'));
  let scheduleBudTimer = null;
  function hideScheduleBud() {
    clearTimeout(scheduleBudTimer);
    scheduleBud.classList.add('is-leaving');
    scheduleBudTimer = setTimeout(() => { scheduleBud.hidden = true; scheduleBud.classList.remove('is-leaving'); }, 280);
  }
  function showScheduleBud(text) {
    clearTimeout(scheduleBudTimer);
    scheduleBud.innerHTML = `${CLOCK_SVG}<span></span>`;
    scheduleBud.querySelector('span').textContent = text;
    scheduleBud.classList.remove('is-leaving');
    scheduleBud.hidden = true;
    void scheduleBud.offsetWidth; // replay the bud's grow-out animation
    scheduleBud.hidden = false;
    // Long enough to read at a glance after looking back up from the composer: 9s, or more for longer text.
    scheduleBudTimer = setTimeout(hideScheduleBud, Math.max(9000, text.split(/\s+/).length * 600));
  }
  scheduleBud.addEventListener('mouseenter', () => clearTimeout(scheduleBudTimer));
  scheduleBud.addEventListener('mouseleave', () => { scheduleBudTimer = setTimeout(hideScheduleBud, 3500); });
  scheduleBud.addEventListener('click', hideScheduleBud);

  function showToast(text, { error } = {}) {
    const toast = document.createElement('div');
    toast.className = `toast glass${error ? ' toast-error' : ''}`;
    toast.textContent = text;
    document.body.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add('toast-visible'));
    setTimeout(() => {
      toast.classList.remove('toast-visible');
      setTimeout(() => toast.remove(), 250);
    }, Math.max(3500, text.split(/\s+/).length * 400));
  }

  function formatSize(bytes) { return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`; }
  const COPY_ICON = '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="2" stroke="currentColor" stroke-width="1.3"/><path d="M10.5 3.5A1.5 1.5 0 0 0 9 2.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 3.5 10.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>';
  const CHECK_ICON = '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m3.5 8.5 3 3 6-7" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const DOWNLOAD_ICON = '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 2.5v7.25M5.25 7.25 8 10l2.75-2.75M3.25 12.75h9.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  // Files are stored as "<timestamp>_<name>" (or "<uuid>_<timestamp>_<name>"); people read and download the clean name.
  const shownName = (name) => String(name || '').replace(/^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}[_-]|\d{10,}_)+/i, '');

  function downloadAttachment(attachment) {
    if (!attachment) return;
    const name = shownName(attachment.name) || baseName(attachment.path) || 'attachment';
    if (attachment.path) {
      vscode.postMessage({ type: 'downloadAttachment', path: attachment.path, name });
      return;
    }
    if (!attachment.uri) return;
    const a = document.createElement('a');
    a.href = attachment.uri;
    a.download = name;
    a.click();
  }
  window.addEventListener('attachment-markup-download', (ev) => {
    const { dataUrl, name } = ev.detail || {};
    if (!dataUrl) return;
    ev.preventDefault();
    vscode.postMessage({ type: 'downloadAttachment', dataUrl, name: name || 'image.png' });
  });

  async function imageToPngBlob(src, imageEl) {
    try {
      const response = await fetch(src);
      const blob = await response.blob();
      if (blob.type === 'image/png') return blob;
    } catch { /* fall through to canvas */ }
    const img = imageEl?.complete && imageEl.naturalWidth ? imageEl : await new Promise((resolve, reject) => {
      const el = new Image();
      el.crossOrigin = 'anonymous';
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = src;
    });
    const width = img.naturalWidth || img.width || 512;
    const height = img.naturalHeight || img.height || 512;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d').drawImage(img, 0, 0, width, height);
    return await new Promise((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(new Error('Could not encode image')), 'image/png'));
  }

  async function copyImageToClipboard(attachment, imageEl) {
    const src = attachment?.uri || imageEl?.src;
    const name = shownName(attachment?.name) || 'image.png';
    if (!src && !attachment?.path) return;
    try {
      if (src && navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
        const blob = await imageToPngBlob(src, imageEl);
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        if (attachment?.path) vscode.postMessage({ type: 'copyAttachment', path: attachment.path, silent: true });
        showToast(`Copied ${name} to clipboard.`);
        return;
      }
    } catch { /* fall back to host clipboard */ }
    if (attachment?.path) {
      vscode.postMessage({ type: 'copyAttachment', path: attachment.path });
      return;
    }
    showToast('Could not copy image to the clipboard.', { error: true });
  }

  let closeImageMenu = null;
  let queueMenuRow = null;
  function openImageContextMenu(x, y, attachment, imageEl, onRename, onMarkup = null, onAnswer = null) {
    const entries = [];
    if (onAnswer) entries.push({ icon: REPLY_ICON, text: 'Answer', action: 'answer', run: onAnswer });
    entries.push(
      { icon: COPY_ICON, text: 'Copy', action: 'copy', run: () => { void copyImageToClipboard(attachment, imageEl); } },
      { icon: DOWNLOAD_ICON, text: 'Download', action: 'download', run: () => downloadAttachment(attachment) },
    );
    if (attachment?.path) {
      entries.push({ icon: FOLDER_ICON, text: window.FILE_MANAGER_LABEL || 'Reveal in File Manager', action: 'reveal', run: () => vscode.postMessage({ type: 'revealFile', path: attachment.path }) });
    }
    if (onRename) entries.push({ icon: PENCIL_SVG, text: 'Rename', action: 'rename', run: () => onRename() });
    if (onMarkup) entries.push({ icon: MARKUP_ICON, text: 'Mark up', action: 'markup', run: onMarkup });
    showContextMenu(x, y, `Actions for ${shownName(attachment?.name) || 'image'}`, entries);
  }

  // One small glass menu for every right-click: entries are { icon, text, action, hint?, run }. The first entry has focus.
  function showContextMenu(x, y, label, entries, queueRow = null, { heading = '', anchor = null, className = '' } = {}) {
    closeImageMenu?.();
    queueMenuRow = queueRow;
    const menu = document.createElement('div');
    menu.className = `image-context-menu${className ? ` ${className}` : ''}`;
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', label);
    const items = entries.map(({ icon, text, action, hint, danger, disabled, title, selected, run }) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `image-context-item${danger ? ' is-danger' : ''}${selected ? ' is-selected' : ''}`;
      if (selected !== undefined) btn.setAttribute('aria-checked', String(Boolean(selected)));
      btn.dataset.action = action;
      btn.setAttribute('role', 'menuitem');
      if (disabled) btn.disabled = true;
      if (title) btn.title = title;
      btn.innerHTML = `${icon}<span>${escapeHtml(text)}</span>${hint ? `<kbd class="image-context-hint">${escapeHtml(hint)}</kbd>` : ''}`;
      btn.addEventListener('click', (event) => { event.stopPropagation(); if (disabled) return; closeImageMenu?.(); run(); });
      return btn;
    });
    const enabled = items.filter(item => !item.disabled);
    const returnFocus = document.activeElement;
    if (heading) {
      const head = document.createElement('div');
      head.className = 'image-context-heading';
      head.textContent = heading;
      menu.append(head);
    }
    menu.append(...items);
    document.body.appendChild(menu);
    const rect = menu.getBoundingClientRect();
    // Opens below the anchor (the clicked pill) or at the pointer; flips above when the bottom edge is too near.
    let top = y;
    if (anchor && y + rect.height > window.innerHeight - 8 && anchor.top - 4 - rect.height >= 8) top = anchor.top - 4 - rect.height;
    menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - rect.width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(top, window.innerHeight - rect.height - 8))}px`;
    const onPointerDown = (event) => { if (!menu.contains(event.target)) closeImageMenu?.(); };
    const onKeyDown = (event) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeImageMenu?.(); return; }
      if (event.key === 'Tab') { closeImageMenu?.(); return; }
      if (menu.contains(event.target)) navigateControls(event, enabled, { wrap: true });
    };
    let openScrollTop = transcriptEl ? transcriptEl.scrollTop : 0;
    let openClientHeight = transcriptEl ? transcriptEl.clientHeight : 0;
    const dismiss = () => closeImageMenu?.();
    const onScroll = (event) => {
      if (event.target instanceof Node && menu.contains(event.target)) return;
      if (event.target === transcriptEl) {
        if (transcriptEl.clientHeight !== openClientHeight) {
          openClientHeight = transcriptEl.clientHeight;
          openScrollTop = transcriptEl.scrollTop;
          return;
        }
        if (Math.abs(transcriptEl.scrollTop - openScrollTop) < 12) return;
      }
      closeImageMenu?.();
    };
    let scrollRaf = requestAnimationFrame(() => {
      scrollRaf = 0;
      if (closeImageMenu && !queueRow) window.addEventListener('scroll', onScroll, true);
    });
    closeImageMenu = () => {
      const restore = menu.contains(document.activeElement);
      closeImageMenu = null;
      queueMenuRow = null;
      if (scrollRaf) { cancelAnimationFrame(scrollRaf); scrollRaf = 0; }
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('blur', dismiss);
      menu.remove();
      if (restore && returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', dismiss);
    (enabled.find(item => item.classList.contains('is-selected')) || enabled[0])?.focus({ preventScroll: true });
  }
  window.showClankerContextMenu = showContextMenu;

  let closeConfirmDialog = null;
  function showConfirmDialog({ title, body, confirmText = 'Confirm', cancelText = 'Cancel', danger = false, choices = null } = {}) {
    closeConfirmDialog?.(false);
    return new Promise((resolve) => {
      const priorFocus = document.activeElement;
      const backdrop = document.createElement('div');
      backdrop.className = 'clanker-confirm-backdrop';
      const dialog = document.createElement('div');
      dialog.className = 'clanker-confirm-dialog';
      dialog.setAttribute('role', 'alertdialog');
      dialog.setAttribute('aria-modal', 'true');
      const titleId = `clanker-confirm-title-${Date.now()}`;
      const bodyId = `clanker-confirm-body-${Date.now()}`;
      dialog.setAttribute('aria-labelledby', titleId);
      if (body) dialog.setAttribute('aria-describedby', bodyId);

      const heading = document.createElement('h3');
      heading.id = titleId;
      heading.className = 'clanker-confirm-title';
      heading.textContent = title || 'Are you sure?';
      dialog.append(heading);

      if (body) {
        const desc = document.createElement('p');
        desc.id = bodyId;
        desc.className = 'clanker-confirm-body';
        desc.textContent = body;
        dialog.append(desc);
      }

      const actions = document.createElement('div');
      actions.className = 'clanker-confirm-actions';
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'clanker-confirm-btn';
      cancelBtn.dataset.action = 'cancel';
      cancelBtn.textContent = cancelText;
      const focusable = [cancelBtn];
      actions.append(cancelBtn);

      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        closeConfirmDialog = null;
        document.removeEventListener('keydown', onKeyDown, true);
        backdrop.remove();
        if (priorFocus && document.contains(priorFocus)) priorFocus.focus({ preventScroll: true });
        resolve(result);
      };

      if (Array.isArray(choices) && choices.length) {
        for (const choice of choices) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = `clanker-confirm-btn ${choice.danger ? 'is-danger' : choice.primary ? 'is-primary' : ''}`.trim();
          btn.dataset.action = String(choice.value);
          btn.textContent = choice.label;
          btn.addEventListener('click', () => finish(choice.value));
          focusable.push(btn);
          actions.append(btn);
        }
      } else {
        const confirmBtn = document.createElement('button');
        confirmBtn.type = 'button';
        confirmBtn.className = `clanker-confirm-btn ${danger ? 'is-danger' : 'is-primary'}`;
        confirmBtn.dataset.action = 'confirm';
        confirmBtn.textContent = confirmText;
        confirmBtn.addEventListener('click', () => finish(true));
        focusable.push(confirmBtn);
        actions.append(confirmBtn);
      }
      dialog.append(actions);
      backdrop.append(dialog);

      const onKeyDown = (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          event.stopImmediatePropagation();
          finish(false);
        } else if (event.key === 'Tab') {
          event.preventDefault();
          const idx = focusable.indexOf(document.activeElement);
          const next = focusable[(idx + (event.shiftKey ? focusable.length - 1 : 1)) % focusable.length];
          next.focus();
        }
      };
      cancelBtn.addEventListener('click', () => finish(false));
      backdrop.addEventListener('pointerdown', (event) => { if (event.target === backdrop) finish(false); });
      closeConfirmDialog = finish;
      document.addEventListener('keydown', onKeyDown, true);
      document.body.append(backdrop);
      cancelBtn.focus({ preventScroll: true });
    });
  }
  window.showClankerConfirm = showConfirmDialog;

  const OPEN_ICON = '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M9 2.5h4.5V7M13.5 2.5 7.5 8.5M11.5 9.5v3a1 1 0 0 1-1 1h-6a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1h3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const MARKUP_ICON = '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M10.5 3.5l2 2M3 13l.7-2.8 7-7 2.1 2.1-7 7L3 13z" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const CAMERA_ICON = '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M2.2 5.4A1.5 1.5 0 0 1 3.7 3.9h1.4l.9-1.4h4l.9 1.4h1.4a1.5 1.5 0 0 1 1.5 1.5v6.4a1.5 1.5 0 0 1-1.5 1.5H3.7a1.5 1.5 0 0 1-1.5-1.5z" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/><circle cx="8" cy="8.6" r="2.4" stroke="currentColor" stroke-width="1.4"/></svg>';
  function lightboxButton(cls, label, html, text = '') {
    const button = document.createElement('button');
    button.type = 'button'; button.className = cls; button.title = label; button.setAttribute('aria-label', label);
    button.innerHTML = text ? `${html}<span>${text}</span>` : html;
    return button;
  }
  // Marks are drawn on the untouched original; the host keeps both files and tells the agents where the marks are.
  function openMarkup(attachment, initialView) {
    if (!attachment?.path || !window.attachmentMarkup) return;
    void window.attachmentMarkup.open({
      initialView, sketch: Boolean(attachment.markup?.sketch), src: attachment.markup?.originalUri || attachment.uri, name: shownName(attachment.name) || 'image', items: attachment.markup?.items || [],
      confirmLabel: attachment.markup?.sketch ? 'Save Sketch' : 'Attach to Message',
      onDone: ({ dataUrl, markup }) => vscode.postMessage({ type: 'saveMarkup', chatId: currentChatId, path: attachment.path, data: dataUrl, markup }),
      onCancel: (problem) => { if (problem) showToast(problem, { error: true }); },
    });
  }
  function openSketch() {
    if (!window.attachmentMarkup) return;
    void window.attachmentMarkup.open({
      sketch: true,
      name: 'sketch.png',
      confirmLabel: 'Attach Sketch',
      onDone: ({ dataUrl, blankDataUrl, markup }) => {
        if (!dataUrl) return;
        vscode.postMessage({ type: 'saveMarkup', chatId: currentChatId, source: 'sketch', data: dataUrl, blankData: blankDataUrl, markup });
      },
      onCancel: (problem) => { if (problem) showToast(problem, { error: true }); },
    });
  }
  const pendingPdfReviews = new Map();
  function savePreviewReview(file, revision, review) {
    const requestId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingPdfReviews.delete(requestId);
        reject(new Error('Saving the reviewed PDF timed out.'));
      }, 60000);
      pendingPdfReviews.set(requestId, error => {
        clearTimeout(timer);
        if (error) reject(new Error(error));
        else resolve();
      });
      vscode.postMessage({ type: 'savePdfReview', requestId, chatId: currentChatId, path: file, review, revision });
    });
  }

  function previewImagePoint(image, x, y) {
    if (!image.naturalWidth || !image.offsetWidth || !image.offsetHeight) return null;
    const rect = image.getBoundingClientRect();
    const css = getComputedStyle(image);
    const padding = side => parseFloat(css[`padding${side}`]) || 0;
    const scaleX = rect.width / image.offsetWidth, scaleY = rect.height / image.offsetHeight;
    const width = (image.clientWidth - padding('Left') - padding('Right')) * scaleX;
    const height = (image.clientHeight - padding('Top') - padding('Bottom')) * scaleY;
    const sourceWidth = image.naturalWidth * scaleX, sourceHeight = image.naturalHeight * scaleY;
    const fit = css.objectFit === 'contain' ? Math.min(width / sourceWidth, height / sourceHeight)
      : css.objectFit === 'cover' ? Math.max(width / sourceWidth, height / sourceHeight) : null;
    const visibleWidth = fit === null ? width : fit * sourceWidth;
    const visibleHeight = fit === null ? height : fit * sourceHeight;
    const left = rect.left + (image.clientLeft + padding('Left')) * scaleX + (width - visibleWidth) / 2;
    const top = rect.top + (image.clientTop + padding('Top')) * scaleY + (height - visibleHeight) / 2;
    const u = (x - left) / visibleWidth, v = (y - top) / visibleHeight;
    if (!(u >= 0 && u <= 1 && v >= 0 && v <= 1)) return null;
    const px = Math.min(image.naturalWidth - 1, Math.floor(u * image.naturalWidth));
    const py = Math.min(image.naturalHeight - 1, Math.floor(v * image.naturalHeight));
    return `pixel (${px}, ${py}) of ${image.naturalWidth}×${image.naturalHeight}, from top left`;
  }

  function previewDocumentPoint(body, event) {
    const target = event.target;
    if (!(target instanceof Element) || !body.contains(target) || target.closest('button, input, video, audio')) return null;
    const image = target.closest('img');
    if (image) {
      const point = previewImagePoint(image, event.clientX, event.clientY);
      if (point) return `image ${[...body.querySelectorAll('img')].indexOf(image) + 1}, ${point}`;
    }
    const selected = window.getSelection();
    const range = selected?.rangeCount && !selected.isCollapsed && body.contains(selected.getRangeAt(0).commonAncestorContainer)
      ? selected.getRangeAt(0) : document.caretRangeFromPoint?.(event.clientX, event.clientY);
    const anchor = range?.startContainer;
    if (anchor?.nodeType === Node.TEXT_NODE && body.contains(anchor) && target.contains(anchor)) {
      const line = anchor.parentElement.closest('.doc-line');
      const block = line || anchor.parentElement.closest('p, li, td, th, h1, h2, h3, h4, h5, h6, pre') || target;
      const prefix = document.createRange();
      prefix.selectNodeContents(block);
      prefix.setEnd(anchor, range.startOffset);
      const offset = prefix.toString().length;
      const index = line ? [...line.parentElement.children].indexOf(line) + 1
        : [...body.querySelectorAll(block.tagName)].indexOf(block) + 1;
      const quote = (!range.collapsed ? range.toString() : block.textContent.slice(Math.max(0, offset - 30), offset + 45)).trim().slice(0, 120);
      return `${line ? 'line' : block.tagName.toLowerCase()} ${index}, character ${offset + 1}${quote ? ` near ${JSON.stringify(quote)}` : ''}`;
    }
    const rect = target.getBoundingClientRect();
    const pct = (value, size) => Number((100 * value / Math.max(1, size)).toFixed(2));
    const index = [...body.querySelectorAll(target.tagName)].indexOf(target) + 1;
    return `${target.tagName.toLowerCase()} ${index}, (${pct(event.clientX - rect.left, rect.width)}%, ${pct(event.clientY - rect.top, rect.height)}%) from top left`;
  }

  function openLightbox(src, caption = '', pdf = false, attachment = null, onChipRenamed = null, extra = {}) {
    const { gallery } = extra;
    const previousFocus = document.activeElement;
    const box = document.createElement('div');
    box.className = 'image-lightbox';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    const frame = document.createElement('div');
    frame.className = 'image-lightbox-frame';
    const toolbar = document.createElement('div');
    toolbar.className = 'image-lightbox-toolbar';
    const label = document.createElement('div');
    label.className = 'image-lightbox-caption';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'image-lightbox-close';
    closeBtn.setAttribute('aria-label', 'Close preview');
    closeBtn.innerHTML = '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
    let viewer = null, navigation = null, closed = false, clearPointComment = null;
    const close = ({ restoreFocus = true } = {}) => {
      if (closed) return;
      closed = true;
      closeImageMenu?.();
      clearPointComment?.();
      navigation?.dispose();
      navigation = null;
      viewer?.dispose?.();
      box.classList.remove('is-open');
      document.removeEventListener('keydown', onKey, true);
      if (restoreFocus) previousFocus?.focus({ preventScroll: true });
      setTimeout(() => box.remove(), 220);
    };

    function render(src, caption, pdf, attachment, onChipRenamed, extra) {
      const restoreFocus = frame.contains(document.activeElement);
      clearPointComment?.();
      navigation?.dispose();
      navigation = null;
      viewer?.dispose?.();
      const sourcePath = extra.openPath || attachment?.path;
      viewer = extra.viewer || (pdf ? window.attachmentPdf.viewer(src, caption, 'page', {
        onSave: sourcePath ? review => savePreviewReview(sourcePath, attachment?.revision, review) : null,
      }) : null);
      const image = viewer?.element || document.createElement('img');
      label.textContent = caption;
      const targetAttachment = attachment || { uri: src, name: caption.split('  ')[0] || 'image.png' };
      box.classList.remove('is-doc', 'is-pdf');
      if (extra.className) box.classList.add(extra.className);
      toolbar.replaceChildren();
      if (extra.viewer) {
        // Text, tables, Word, Excel, CAD, audio and video: a bounded preview inside the window, the original in the editor or the file dialog.
        box.classList.add('is-doc');
        box.setAttribute('aria-label', caption || 'Attachment preview');
        const canMarkCad = Boolean(viewer?.captureView && window.attachmentMarkup && targetAttachment.path);
        if (canMarkCad) {
          const markBtn = lightboxButton('image-lightbox-markup', 'Capture and annotate this CAD view', CAMERA_ICON, 'Snapshot');
          markBtn.addEventListener('click', async (event) => {
            event.stopPropagation();
            markBtn.disabled = true;
            try {
              const snap = await viewer.captureView();
              if (closed || !markBtn.isConnected) return;
              if (!snap?.dataUrl) { showToast('Wait for this CAD model to finish loading.', { error: true }); return; }
              close();
              openCadMarkup({ path: targetAttachment.path, name: targetAttachment.name || caption, snap, source: extra.source || 'chat' });
            } finally {
              if (markBtn.isConnected) markBtn.disabled = false;
            }
          });
          toolbar.append(markBtn);
        }
        const openBtn = lightboxButton('image-lightbox-open', `Open ${caption} in editor`, OPEN_ICON);
        openBtn.addEventListener('click', (event) => { event.stopPropagation(); if (targetAttachment.path) vscode.postMessage({ type: 'openFile', path: targetAttachment.path }); });
        const downloadBtn = lightboxButton('image-lightbox-download', `Download ${caption}`, DOWNLOAD_ICON);
        downloadBtn.addEventListener('click', (event) => { event.stopPropagation(); downloadAttachment(targetAttachment); });
        toolbar.append(...(targetAttachment.path ? [openBtn] : []), ...(extra.noDownload ? [] : [downloadBtn]), closeBtn);
      } else if (!pdf) {
        const downloadBtn = document.createElement('button');
        downloadBtn.type = 'button';
        downloadBtn.className = 'image-lightbox-download';
        const syncLightboxName = () => {
          const clean = shownName(targetAttachment.name) || 'image.png';
          const dims = targetAttachment.dims ? `${targetAttachment.dims} px` : '';
          const nextCaption = `${clean}  ${dims}`.trim();
          label.textContent = nextCaption;
          image.alt = nextCaption;
          box.setAttribute('aria-label', nextCaption);
          const downloadTitle = `Download ${clean}`;
          downloadBtn.title = downloadTitle;
          downloadBtn.setAttribute('aria-label', downloadTitle);
          onChipRenamed?.();
        };
        syncLightboxName();
        downloadBtn.innerHTML = DOWNLOAD_ICON;
        downloadBtn.addEventListener('click', (event) => { event.stopPropagation(); downloadAttachment(targetAttachment); });
        image.src = src;
        if (isSvgAttachment(targetAttachment)) image.classList.add('attachment-svg-preview');
        image.addEventListener('contextmenu', (event) => {
          event.preventDefault();
          event.stopPropagation();
          const answerPath = extra.openPath || targetAttachment.path || '';
          const onAnswer = answerPath || targetAttachment.name
            ? () => { close(); answerPreview({ path: answerPath, name: targetAttachment.name || caption, mediaKind: 'image' }); }
            : null;
          openImageContextMenu(event.clientX, event.clientY, targetAttachment, image, () => renameAttachmentInline(label, targetAttachment, syncLightboxName), null, onAnswer);
        });
        if (extra.markup) {
          const markBtn = lightboxButton('image-lightbox-markup', 'Mark up image', MARKUP_ICON, 'Mark up');
          markBtn.addEventListener('click', (event) => { event.stopPropagation(); const view = navigation?.snapshot(); close(); extra.markup(view); });
          toolbar.append(markBtn);
        }
        if (extra.openPath) {
          const openBtn = lightboxButton('image-lightbox-open', `Open ${caption} in editor`, OPEN_ICON);
          openBtn.addEventListener('click', (event) => { event.stopPropagation(); vscode.postMessage({ type: 'openFile', path: extra.openPath }); });
          toolbar.append(openBtn);
        }
        toolbar.append(downloadBtn, closeBtn);
      } else {
        box.classList.add('is-pdf');
        box.setAttribute('aria-label', caption || 'Attachment preview');
        const openPath = extra.openPath || targetAttachment.path;
        const canMarkPdf = Boolean(viewer?.capturePage && window.attachmentMarkup && (extra.markupPdf || openPath));
        if (canMarkPdf) {
          const markBtn = lightboxButton('image-lightbox-markup', 'Mark up current PDF page', MARKUP_ICON, 'Mark up page');
          markBtn.addEventListener('click', async (event) => {
            event.stopPropagation();
            markBtn.disabled = true;
            try {
              const snap = await viewer.capturePage();
              if (closed || !markBtn.isConnected) return;
              if (!snap?.dataUrl) { showToast('Wait for this PDF page to finish loading.', { error: true }); return; }
              close();
              if (extra.markupPdf) extra.markupPdf(snap);
              else openPdfPageMarkup({ path: openPath, name: targetAttachment.name || caption, uri: src, ...snap });
            } finally {
              if (markBtn.isConnected) markBtn.disabled = false;
            }
          });
          toolbar.append(markBtn);
        }
        if (openPath) {
          const openBtn = lightboxButton('image-lightbox-open', `Open ${caption} in editor`, OPEN_ICON);
          openBtn.addEventListener('click', (event) => { event.stopPropagation(); vscode.postMessage({ type: 'openFile', path: openPath }); });
          toolbar.append(openBtn);
        }
        if (targetAttachment.uri || targetAttachment.path) {
          const downloadBtn = lightboxButton('image-lightbox-download', `Download ${caption}`, DOWNLOAD_ICON);
          downloadBtn.addEventListener('click', (event) => { event.stopPropagation(); downloadAttachment(targetAttachment); });
          toolbar.append(downloadBtn);
        }
        toolbar.append(closeBtn);
      }
      if (viewer || pdf) {
        const previewPath = extra.openPath || targetAttachment.path || '';
        const previewName = targetAttachment.name || caption;
        if (previewPath || previewName) {
          image.addEventListener('contextmenu', (event) => {
            if (event.defaultPrevented || event.shiftKey) return;
            event.preventDefault();
            event.stopPropagation();
            const entries = [
              { icon: REPLY_ICON, text: 'Answer', action: 'answer', run: () => { close(); answerPreview({ path: previewPath, name: previewName, mediaKind: pdf ? 'pdf' : '' }); } },
            ];
            if (previewPath) {
              entries.push(
                { icon: OPEN_ICON, text: 'Open', action: 'open', run: () => vscode.postMessage({ type: 'openFile', path: previewPath }) },
                { icon: FOLDER_ICON, text: window.FILE_MANAGER_LABEL || 'Reveal in File Manager', action: 'reveal', run: () => vscode.postMessage({ type: 'revealFile', path: previewPath }) },
                { icon: COPY_ICON, text: 'Copy path', action: 'copy-path', run: () => vscode.postMessage({ type: 'copyFilePath', path: previewPath, mode: 'path' }) },
              );
            }
            if (!extra.noDownload && (targetAttachment.uri || targetAttachment.path)) {
              entries.push({ icon: DOWNLOAD_ICON, text: 'Download', action: 'download', run: () => downloadAttachment(targetAttachment) });
            }
            showContextMenu(event.clientX, event.clientY, `Actions for ${shownName(previewName) || 'preview'}`, entries);
          });
        }
      }
      if (!viewer && !pdf) {
        const viewport = document.createElement('div');
        viewport.className = 'image-zoom-viewport';
        image.draggable = false;
        viewport.append(image);
        frame.replaceChildren(toolbar, viewport);
        navigation = window.attachmentMarkup.imageNavigation(viewport, image);
      } else frame.replaceChildren(toolbar, image);
      if (sourcePath && !pdf && window.previewReview && (!viewer || viewer.captureView || image.querySelector('.doc-preview-body'))) {
        const annotate = lightboxButton('preview-point-tool', 'Comment on a spot', REPLY_ICON, 'Comment');
        toolbar.prepend(annotate);
        const area = viewer ? image : image.parentElement;
        let armed = false, note, pin, start;
        function reset() {
          armed = false;
          annotate.setAttribute('aria-pressed', 'false');
          area.classList.remove('is-commenting');
          note?.remove();
          note = null;
          pin?.remove();
          pin = null;
          viewer?.clearReviewPoint?.();
        }
        annotate.onclick = () => {
          if (armed || note) { reset(); return; }
          armed = true;
          annotate.setAttribute('aria-pressed', 'true');
          area.classList.add('is-commenting');
          showToast(viewer?.pickReviewPoint ? 'Click a surface on the model.' : 'Click the spot you want to comment on.');
        };
        const down = event => { if (armed) start = [event.clientX, event.clientY]; };
        const pick = event => {
          if (!armed || event.button !== 0 || !start || Math.hypot(event.clientX - start[0], event.clientY - start[1]) > 6) return;
          const { clientX: x, clientY: y } = event;
          let location;
          if (viewer?.pickReviewPoint) {
            if (!event.target.classList.contains('cad-canvas')) return;
            const hit = viewer.pickReviewPoint(x, y);
            if (!hit) return;
            location = `${hit.point.length === 3 ? 'XYZ' : 'XY'} (${hit.point.map(value => Number(value.toFixed(5))).join(', ')}) ${hit.unit}${hit.part ? ` on ${hit.part}` : ''}`;
          } else if (!viewer) {
            if (event.target !== image && event.target !== area) return;
            event.preventDefault();
            event.stopPropagation();
            location = previewImagePoint(image, x, y);
          } else {
            const body = event.target.closest('.doc-preview-body');
            if (body && !event.target.closest('.pdf-preview')) location = previewDocumentPoint(body, event);
          }
          if (!location) return;
          event.preventDefault();
          event.stopPropagation();
          armed = false;
          area.classList.remove('is-commenting');
          if (!viewer?.pickReviewPoint) {
            pin = document.createElement('span');
            pin.className = 'preview-review-pin preview-point-pin';
            pin.style.left = `${x}px`;
            pin.style.top = `${y}px`;
            box.append(pin);
          }
          const name = shownName(targetAttachment.name) || baseName(sourcePath);
          const editor = window.previewReview.noteEditor(location, value => {
            close({ restoreFocus: false });
            addReplyQuote(`Review comment on ${sourcePath} · ${location}\n${value}`, name, { kind: 'comment', path: sourcePath });
          }, () => { reset(); annotate.focus(); }, 'Add to draft');
          note = editor.form;
          note.classList.add('preview-point-note');
          frame.append(note);
          editor.focus();
        };
        area.addEventListener('pointerdown', down, true);
        area.addEventListener('click', pick, true);
        clearPointComment = () => {
          reset();
          area.removeEventListener('pointerdown', down, true);
          area.removeEventListener('click', pick, true);
          clearPointComment = null;
        };
      }
      if (restoreFocus) closeBtn.focus({ preventScroll: true });
    }

    box.append(frame, label);
    const navigable = gallery?.items.length > 1;
    let index = gallery?.index ?? 0;
    if (gallery) {
      box.classList.add('is-gallery');
      label.setAttribute('aria-live', 'polite');
    }
    let updateNavigation;
    if (navigable) {
      const nav = document.createElement('div');
      nav.className = 'image-lightbox-nav';
      nav.setAttribute('role', 'group');
      nav.setAttribute('aria-label', 'Attachment navigation');
      const prev = lightboxButton('image-lightbox-step', 'Previous attachment', CHEVRON_SVG);
      const next = lightboxButton('image-lightbox-step', 'Next attachment', CHEVRON_SVG);
      prev.setAttribute('aria-keyshortcuts', 'ArrowLeft');
      next.setAttribute('aria-keyshortcuts', 'ArrowRight');
      const count = document.createElement('span');
      count.className = 'image-lightbox-count';
      updateNavigation = () => {
        prev.setAttribute('aria-disabled', String(index === 0));
        next.setAttribute('aria-disabled', String(index === gallery.items.length - 1));
        count.textContent = `${index + 1} of ${gallery.items.length}`;
      };
      prev.addEventListener('click', () => move(-1));
      next.addEventListener('click', () => move(1));
      nav.append(prev, count, next);
      box.append(nav);
    }
    let visit = 0;
    function visitItem() {
      const item = gallery.items[index];
      const currentVisit = ++visit;
      updateNavigation?.();
      const show = (reply) => {
        if (closed || currentVisit !== visit) return;
        render(...gallery.preview(item, reply, close));
      };
      if (!item.file || item.reply || previewCache.has(item.file)) show(item.reply || previewCache.get(item.file));
      else {
        show({ loading: true });
        void loadPreview(item.file, { fallbackPaths: item.fallbackPaths }).then(show);
      }
    }
    function move(delta) {
      const next = index + delta;
      if (next < 0 || next >= gallery.items.length) return;
      index = next;
      visitItem();
    }

    const onKey = (event) => {
      if (closeImageMenu || box.querySelector('.attachment-rename')) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        const cancel = box.querySelector('.preview-note-cancel');
        if (cancel) cancel.click();
        else close();
      }
      if (navigable && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
        && !event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey
        && !event.target.closest?.('input, select, textarea, audio, video, [contenteditable]')) {
        event.preventDefault();
        event.stopPropagation();
        move(event.key === 'ArrowLeft' ? -1 : 1);
      }
      if (event.key === 'Tab') {
        const focusable = [...box.querySelectorAll('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), audio[controls], video[controls], [tabindex="0"]')]
          .filter((el) => el.getClientRects().length);
        const first = focusable[0], last = focusable.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    };
    closeBtn.addEventListener('click', close);
    box.addEventListener('click', (event) => { if (event.target === box || event.target === frame || event.target === toolbar || event.target === label) close(); });
    if (gallery) visitItem();
    else render(src, caption, pdf, attachment, onChipRenamed, extra);
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(box);
    requestAnimationFrame(() => { if (!closed) { box.classList.add('is-open'); closeBtn.focus({ preventScroll: true }); } });
  }
  function openAttachedFileGallery(chip) {
    const items = [...chip.parentElement.children].filter(item => item._previewAttachment);
    openLightbox('', '', false, null, null, { gallery: {
      items, index: items.indexOf(chip), preview: (item, _reply, close) => item._previewAttachment(close),
    } });
  }
  function renderAttachments(dropId) {
    attachmentStrip.replaceChildren(...attachments.map((attachment) => attachmentChip(attachment, () => {
      if (attachment.pending) {
        const pending = pendingAttachments.get(attachment.requestId);
        pending?.finish(true);
        URL.revokeObjectURL(attachment.uri);
      }
      vscode.postMessage({ type: 'removeAttachment', path: attachment.path }); attachments = attachments.filter((item) => item.path !== attachment.path); renderAttachments();
    })), ...selectedSkills.map(name => skillChip(name, true)));
    saveQueueEdit(false, { dropId });
    saveDraft(false, dropId);
    renderSuggestedFile();
  }
  // Click the name on a composer chip (or pick Rename from the image right-click menu) to rename the file. Enter or clicking away saves, Esc cancels.
  function renameAttachmentInline(nameEl, attachment, onRenamed) {
    if (!nameEl?.isConnected) return;
    const input = document.createElement('input');
    input.className = 'attachment-rename';
    const clean = shownName(attachment.name);
    const ext = clean.includes('.') ? clean.slice(clean.lastIndexOf('.')) : '';
    const currentBase = clean.slice(0, clean.length - ext.length);
    input.value = currentBase;
    input.maxLength = 60;
    input.setAttribute('aria-label', 'Image name');
    nameEl.replaceWith(input);
    input.focus(); input.select();
    let done = false;
    const finish = (save) => {
      if (done) return; done = true;
      const next = input.value.trim().replace(new RegExp(`${ext.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'), '').trim();
      input.replaceWith(nameEl);
      if (save && next && next !== currentBase) {
        const stamp = /^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}[_-]|\d{10,}_)+/i.exec(attachment.name)?.[0] || '';
        attachment.name = `${stamp}${next}${ext}`;
        onRenamed?.();
        if (attachment.path) vscode.postMessage({ type: 'renameAttachment', path: attachment.path, name: next });
      }
    };
    input.addEventListener('keydown', (event) => { event.stopPropagation(); if (event.key === 'Enter') { event.preventDefault(); finish(true); } if (event.key === 'Escape') { event.preventDefault(); finish(false); } });
    input.addEventListener('click', (event) => event.stopPropagation());
    input.addEventListener('blur', () => finish(true));
  }
  const isSvgAttachment = (attachment) => attachment.mime === 'image/svg+xml' || /\.svg$/i.test(attachment.name);

  // A composer chip (with remove) or, without onRemove, a sent bubble's read-only pill.
  function attachmentChip(attachment, onRemove, { passive = false } = {}) {
    const chip = document.createElement('div'); chip.className = 'attachment-chip';
    const isPdf = !passive && Boolean(attachment.uri && (attachment.mime === 'application/pdf' || /\.pdf$/i.test(attachment.name)));
    const isSvg = isSvgAttachment(attachment);
    const docKind = window.attachmentDocs?.kind(attachment);
    const isImage = attachment.uri && docKind !== 'cad' && (attachment.mime?.startsWith('image/') || isSvg);
    // Only still, drawable images can be marked up, and only before they are sent.
    const canMark = Boolean(onRemove && isImage && !isSvg && !/^image\/(?:gif|apng|x-icon)$/.test(attachment.mime) && attachment.path && window.attachmentMarkup);
    const label = document.createElement('span'); label.className = 'attachment-label';
    const name = document.createElement('span'); name.className = 'attachment-name'; name.textContent = shownName(attachment.name);
    const meta = document.createElement('span'); meta.className = 'attachment-meta';
    const withPx = (dims) => (dims ? `${dims} px` : '');
    const imageMeta = () => `${withPx(attachment.dims)}${attachment.markup ? `${attachment.dims ? ' · ' : ''}${attachment.markup.sketch ? 'sketch' : 'marked up'}` : ''}`;
    meta.textContent = attachment.pending ? 'Attaching…' : isImage ? imageMeta()
      : passive && !Number.isFinite(attachment.size) ? 'File' : formatSize(attachment.size);
    if (attachment.pending) { chip.classList.add('is-attaching'); chip.setAttribute('aria-busy', 'true'); }
    label.append(name, meta);
    if (attachment.markup) chip.classList.add('is-marked');
    let remove = null;
    let download = null;
    const syncChip = () => {
      const clean = shownName(attachment.name);
      name.textContent = clean;
      if (isImage && !attachment.pending) meta.textContent = imageMeta();
      if (chip._previewAttachment) {
        chip.title = `Preview ${clean}`;
        chip.setAttribute('aria-label', chip.title);
      }
      if (download) {
        download.title = `Download ${clean}`;
        download.setAttribute('aria-label', download.title);
      }
      if (remove) {
        remove.title = `Remove ${clean}`;
        remove.setAttribute('aria-label', remove.title);
      }
    };
    chip._attachment = attachment;
    chip._syncChip = syncChip;
    if (isImage || isPdf) {
      const image = document.createElement('img'); image.alt = '';
      if (isSvg) image.classList.add('attachment-svg');
      if (isPdf) {
        image.classList.add('attachment-pdf'); image.hidden = true;
        const placeholder = document.createElement('span'); placeholder.className = 'attachment-preview-placeholder'; placeholder.textContent = 'PDF'; chip.append(placeholder);
        meta.textContent = 'Loading preview…';
        void window.attachmentPdf.thumbnail(attachment.uri).then(result => {
          image.src = result.uri; image.hidden = false; placeholder.remove();
          meta.textContent = `${result.pages} ${result.pages === 1 ? 'page' : 'pages'} · ${formatSize(attachment.size)}`;
        }).catch(() => { meta.textContent = `${formatSize(attachment.size)} · Preview unavailable`; });
      } else image.src = attachment.uri;
      if (!isPdf && !attachment.dims) image.addEventListener('load', () => { attachment.dims = `${image.naturalWidth}×${image.naturalHeight}`; if (!attachment.pending) meta.textContent = imageMeta(); }, { once: true });
      chip.appendChild(image);
    } else if (docKind && !passive) {
      const tile = window.attachmentDocs.thumbnail(attachment, formatSize);
      chip.append(tile.element);
      void tile.ready.then((text) => { if (text && chip.isConnected !== false) meta.textContent = text; });
    }
    if (passive && !isImage) {
      const icon = document.createElement('span');
      icon.className = 'attachment-preview-placeholder';
      const extension = /\.([^.]+)$/.exec(attachment.name || '')?.[1];
      icon.textContent = extension?.slice(0, 4).toUpperCase() || 'FILE';
      chip.append(icon);
    }
    if (!passive && (attachment.name || attachment.uri || attachment.path)) {
      chip._previewAttachment = (close) => {
        const caption = shownName(attachment.name);
        const { uri, path } = attachment;
        if (isImage) return [uri, caption, false, attachment, syncChip, { markup: canMark ? view => openMarkup(attachment, view) : null }];
        if (isPdf) return [uri, caption, true, attachment, syncChip, {}];
        const hooks = cadPreviewHooks({ path, name: attachment.name || caption, source: 'attachment', close });
        const viewer = window.attachmentDocs?.viewer(attachment, caption, formatSize, loadPreview, hooks) || attachmentPreviewStatus('Preview unavailable');
        return [uri, caption, false, attachment, syncChip, { viewer, noDownload: !uri && !path, source: 'attachment' }];
      };
      chip.classList.add('is-previewable');
      chip.tabIndex = 0;
      const preview = () => openAttachedFileGallery(chip);
      chip.addEventListener('click', preview);
      chip.addEventListener('keydown', event => { if (event.target === chip && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); preview(); } });
    }
    chip.append(label);
    if (!passive && isImage) {
      chip.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const bubble = chip.closest('.msg');
        const onAnswer = bubble ? () => answerPreview({ path: attachment.path || '', name: attachment.name || '', mediaKind: 'image', bubble }) : null;
        openImageContextMenu(event.clientX, event.clientY, attachment, chip.querySelector('img'), () => renameAttachmentInline(name, attachment, syncChip), canMark ? () => openMarkup(attachment) : null, onAnswer);
      });
    }
    if (!passive && !attachment.pending && (attachment.path || attachment.uri)) {
      download = document.createElement('button');
      download.type = 'button';
      download.className = 'attachment-download';
      download.innerHTML = DOWNLOAD_ICON;
      download.title = `Download ${shownName(attachment.name)}`;
      download.setAttribute('aria-label', download.title);
      download.addEventListener('click', (event) => { event.stopPropagation(); downloadAttachment(attachment); });
      download.addEventListener('keydown', (event) => event.stopPropagation());
      chip.append(download);
    }
    if (onRemove) {
      name.title = 'Click to rename';
      name.classList.add('is-renamable');
      name.addEventListener('click', (event) => { event.stopPropagation(); if (!attachment.pending) renameAttachmentInline(name, attachment, syncChip); });
      remove = document.createElement('button'); remove.type = 'button'; remove.className = 'attachment-remove'; remove.textContent = '×'; remove.title = `Remove ${shownName(attachment.name)}`; remove.setAttribute('aria-label', remove.title);
      remove.addEventListener('click', (event) => { event.stopPropagation(); onRemove(); });
      remove.addEventListener('keydown', (event) => event.stopPropagation());
      chip.append(remove);
    }
    syncChip();
    return chip;
  }
  // A pasted or dropped image is kept at 2000px on its long edge at most. The models shrink anything larger themselves
  // (Claude to 1568 or 2576px, GPT to 2048px), so the extra pixels only cost upload time and disk, and a request holding
  // more than 20 images is rejected by the Claude API if any of them is over 2000px. Smaller images are stored untouched.
  const MAX_IMAGE_EDGE = 2000;
  async function capImage(file) {
    if (!/^image\/(png|jpeg)$/.test(file.type)) return file;
    try {
      const bitmap = await createImageBitmap(file);
      const scale = MAX_IMAGE_EDGE / Math.max(bitmap.width, bitmap.height);
      if (scale >= 1) { bitmap.close(); return file; }
      const canvas = new OffscreenCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
      const context = canvas.getContext('2d');
      context.imageSmoothingQuality = 'high';
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      bitmap.close();
      return await canvas.convertToBlob({ type: file.type, quality: 0.92 }); // PNG stays lossless; a JPEG is re-encoded once
    } catch { return file; }
  }
  function requestUriDrop(type, uris, chatId = currentChatId) {
    if (!chatId) return Promise.resolve(false);
    const uriDropId = crypto.randomUUID();
    let resolve;
    const done = new Promise(finish => { resolve = finish; });
    const timer = setTimeout(() => finishUriDrop(uriDropId, chatId, false), 60000);
    pendingUriDrops.set(uriDropId, { chatId, done, resolve, timer });
    if (waitingToSend && waitingToSend.chatId === chatId) waitingToSend.pending.push(done);
    vscode.postMessage({ type, uris, chatId, uriDropId });
    return done;
  }
  function finishUriDrop(id, chatId, ok) {
    const drop = pendingUriDrops.get(id);
    if (!drop || drop.chatId !== chatId) return;
    pendingUriDrops.delete(id);
    clearTimeout(drop.timer);
    drop.resolve(ok);
    if (!ok && currentChatId === chatId && !drop.errorReported) showToast('Some dropped items could not be added. Review the draft before sending.', { error: true });
  }
  function readAttachment(file, fallbackUri = '') {
    if (!file) return;
    const chatId = currentChatId;
    const requestId = crypto.randomUUID();
    const preview = { requestId, path: `pending:${requestId}`, name: file.name || 'image.png', mime: file.type, size: file.size, uri: URL.createObjectURL(file), pending: true };
    let resolve;
    const done = new Promise(finish => { resolve = finish; });
    const pending = { chatId, preview, done, finish(ok) { clearTimeout(pending.timer); pendingAttachments.delete(requestId); resolve(ok); } };
    pending.timer = setTimeout(() => attachmentFinished(requestId, null, 'Attaching timed out. Please paste the image again.'), 60000);
    pendingAttachments.set(requestId, pending);
    if (waitingToSend && waitingToSend.chatId === chatId) waitingToSend.pending.push(done);
    attachments.push(preview);
    renderAttachments(); // paint and start the dock animation before decoding or resizing
    const fallbackOrFail = (msg) => {
      if (fallbackUri) {
        if (pendingAttachments.has(requestId)) void requestUriDrop('attachUris', [fallbackUri], chatId).then(ok => attachmentFinished(requestId, null, '', ok));
        return;
      }
      attachmentFinished(requestId, null, msg);
    };
    void capImage(file).then((image) => {
      if (!pendingAttachments.has(requestId)) return;
      if (image.size > window.ATTACHMENT_UPLOAD_LIMIT) {
        fallbackOrFail(`This file exceeds the ${window.ATTACHMENT_UPLOAD_LIMIT / 1048576} MiB upload limit. Use Attach files… to add it from disk.`);
        return;
      }
      const reader = new FileReader();
      reader.onload = () => { if (pendingAttachments.has(requestId)) vscode.postMessage({ type: 'attachmentData', requestId, chatId, name: file.name || 'image.png', mime: file.type || 'application/octet-stream', data: reader.result }); };
      reader.onerror = () => fallbackOrFail('Could not read the attachment. Please paste it again.');
      reader.readAsDataURL(image);
    }).catch(() => fallbackOrFail('Could not prepare the attachment. Please paste it again.'));
  }
  function attachmentFinished(requestId, attachment, error, ok = Boolean(attachment)) {
    const pending = pendingAttachments.get(requestId);
    if (!pending) { if (attachment) vscode.postMessage({ type: 'removeAttachment', path: attachment.path }); return; }
    const files = pending.chatId === currentChatId ? attachments : chatDrafts.get(pending.chatId)?.files;
    const at = files?.findIndex(file => file.requestId === requestId) ?? -1;
    if (at >= 0) files.splice(at, 1, ...(attachment ? [attachment] : []));
    URL.revokeObjectURL(pending.preview.uri);
    pending.finish(ok);
    if (pending.chatId === currentChatId) renderAttachments();
    if (error) showToast(error, { error: true });
  }
  attachBtn.setAttribute('aria-haspopup', 'listbox');
  attachBtn.setAttribute('aria-expanded', 'false');
  // Linux: a middle click pastes the X11 primary selection, i.e. whatever text was last highlighted anywhere (the composer's own
  // text included), which lands as unrelated fragments. Only Ctrl/Cmd+V, Shift+Insert and the context menu paste here.
  let middleClickAt = 0;
  for (const eventName of ['mousedown', 'mouseup', 'auxclick']) {
    promptInput.addEventListener(eventName, (event) => {
      if (event.button !== 1) return;
      middleClickAt = Date.now();
      event.preventDefault();
    });
  }
  promptInput.addEventListener('paste', (event) => {
    if (Date.now() - middleClickAt < 400) { event.preventDefault(); return; }
    const files = [...(event.clipboardData?.items || [])].filter(item => item.kind === 'file');
    if (files.length) {
      event.preventDefault();
      for (const item of files) readAttachment(item.getAsFile());
      return;
    }
    // Linux file managers (Dolphin/GTK) copy files onto the clipboard as text/uri-list rather than File items.
    const types = event.clipboardData?.types ? [...event.clipboardData.types] : [];
    if (types.some(t => /(?:uri-?list|gnome-copied-files)/i.test(t))) {
      const uris = window.dropZone?.droppedUris?.(event.clipboardData) || [];
      if (uris.length) { event.preventDefault(); void requestUriDrop('attachUris', uris); }
    }
  });
  // The whole window is one drop zone. External OS file drops land directly when dragged onto the chat panel;
  // drags starting inside VS Code (Explorer / editor tabs) still require Shift because VS Code's outer workbench captures them.
  const dropOverlay = document.createElement('div');
  dropOverlay.className = 'drop-overlay';
  dropOverlay.setAttribute('aria-hidden', 'true');
  dropOverlay.innerHTML = '<div class="drop-overlay-card"><svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 2.5v8M4.75 7.25 8 10.5l3.25-3.25M3 13.5h10" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg><span>Drop files, folders, or projects to add context</span></div>';
  document.body.appendChild(dropOverlay);
  window.dropZone.createDropZone({
    doc: document,
    win: window,
    setActive: (on) => document.body.classList.toggle('attachment-dragging', on),
    onDrop: (event) => {
      const result = window.dropZone.classifyDrop(event.dataTransfer);
      if (result.kind === 'ideUris') { void requestUriDrop('dropIdeUris', result.uris); return; }
      if (result.kind === 'mentions') { void requestUriDrop('mentionUris', result.uris); return; }
      if (result.kind === 'uris') { void requestUriDrop('attachUris', result.uris); return; }
      if (result.kind === 'snippet') {
        addReplyQuote(result.text, 'Dropped selection', { kind: 'selection' });
        promptInput.focus();
        return;
      }
      if (result.kind === 'files') {
        result.files.forEach((file, i) => readAttachment(file, result.uris.length === result.files.length ? result.uris[i] : ''));
      }
    },
  });
  attachBtn.title = 'Add skill, file, MCP or tool (Shift+click for files)';

  // ---------- P17-Q: @-mentions ----------
  // The textarea keeps plain `@relative/path` tokens (what the CLI receives);
  // each one also shows as a badge chip above the composer, and Backspace
  // right behind a token removes it whole.
  let workspaceFiles = null; // null: not asked yet; []: asked, pending
  let workspaceRoot = '';
  const mentioned = new Set();
  const mentionStrip = document.createElement('div');
  mentionStrip.className = 'mention-strip';
  const suggestedFileStrip = document.createElement('div');
  suggestedFileStrip.className = 'suggested-file-strip';
  contextStrip.append(mentionStrip, suggestedFileStrip);
  let suggestActiveFileEnabled = window.SUGGEST_ACTIVE_FILE !== false;
  let activeEditorFile = null;
  let attachingSuggestedUri = '';
  const SUGGESTED_PLUS_ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" aria-hidden="true"><path d="M8 3.25v9.5M3.25 8h9.5"/></svg>';
  const normSuggestedPath = (value) => String(value || '').replaceAll('\\', '/').replace(/\/+/g, '/').trim();
  function isSuggestedFileAttached(file) {
    if (!file) return false;
    const targetFs = normSuggestedPath(file.fsPath);
    const targetRel = normSuggestedPath(file.relPath);
    const targetUri = String(file.uri || '').trim();
    for (const item of mentioned) {
      const m = normSuggestedPath(item);
      if ((targetRel && m === targetRel) || (targetFs && m === targetFs)) return true;
    }
    const draftText = promptInput.value || '';
    if ((targetRel && draftText.includes(`@${targetRel}`)) || (targetFs && draftText.includes(`@${targetFs}`))) return true;
    for (const att of attachments) {
      if (targetFs && normSuggestedPath(att.sourcePath) === targetFs) return true;
      if (targetUri && att.sourceUri && String(att.sourceUri).trim() === targetUri) return true;
    }
    return false;
  }
  function suggestedFileExt(file) {
    const ref = String(file?.relPath || file?.name || '');
    if (ENV_FILE.test(ref)) return 'env';
    if (DOTFILE_RE.test(ref)) return ref.split(/[\\/]/).pop().slice(1).split('.')[0].toLowerCase();
    if (EXTENSIONLESS_FILE.test(ref)) return ref.split(/[\\/]/).pop().toLowerCase();
    const m = FILE_REF.exec(ref);
    return m ? m[2].toLowerCase() : '';
  }
  function renderSuggestedFile() {
    if (!suggestActiveFileEnabled || !activeEditorFile || !activeEditorFile.uri || isSuggestedFileAttached(activeEditorFile)) {
      if (suggestedFileStrip.childElementCount) suggestedFileStrip.replaceChildren();
      return;
    }
    const file = activeEditorFile;
    const busy = Boolean(attachingSuggestedUri && attachingSuggestedUri === file.uri);
    const existing = suggestedFileStrip.firstElementChild;
    if (existing && existing.dataset.uri === file.uri && existing.dataset.rel === (file.relPath || '')) {
      existing.disabled = busy;
      existing.setAttribute('aria-busy', busy ? 'true' : 'false');
      return;
    }
    const ext = suggestedFileExt(file);
    const kind = FILE_KIND[ext] || 'doc';
    const shownPath = file.relPath || file.name;
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'suggested-file-chip';
    chip.dataset.uri = file.uri;
    chip.dataset.rel = file.relPath || '';
    chip.dataset.ext = ext;
    chip.dataset.kind = kind;
    chip.disabled = busy;
    chip.setAttribute('aria-busy', busy ? 'true' : 'false');
    chip.title = `Attach open file: ${shownPath}`;
    chip.setAttribute('aria-label', `Attach open file ${file.name}`);
    const plus = document.createElement('span');
    plus.className = 'suggested-file-plus';
    plus.innerHTML = SUGGESTED_PLUS_ICON;
    const icon = document.createElement('span');
    icon.className = 'suggested-file-icon';
    icon.innerHTML = FILE_ICONS[kind] || FILE_ICONS.doc;
    const name = document.createElement('span');
    name.className = 'suggested-file-name';
    name.textContent = file.name;
    chip.append(plus, icon, name);
    chip.addEventListener('click', () => {
      if (!activeEditorFile || attachingSuggestedUri === file.uri) return;
      attachingSuggestedUri = file.uri;
      renderSuggestedFile();
      vscode.postMessage({ type: 'attachSuggestedFile', chatId: currentChatId, uri: file.uri });
    });
    suggestedFileStrip.replaceChildren(chip);
  }
  // ---------- Menus on the composer's upper glass slab ----------
  // The model picker, the permission picker and the @ / "/" lists are one kind of surface: a menu resting on the composer's
  // top edge, above any queued prompts, fused to the composer by the upper slab (liquid-glass.js) the way the model menu always was.
  // Each lives in its own stage on the body: the dock's goo filter (.compose-row) would clip a menu this tall.
  function createIslandMenu(className, label) {
    const menu = document.createElement('div');
    menu.className = `model-menu glass ${className}`.trim();
    menu.setAttribute('role', 'listbox');
    menu.setAttribute('aria-label', label);
    const stage = document.createElement('div');
    stage.className = 'model-menu-stage';
    const fillets = document.createElement('div');
    fillets.className = 'model-menu-fillets';
    stage.append(menu, fillets);
    document.body.appendChild(stage);
    return menu;
  }
  const islandMenuOpen = (menu) => menu.classList.contains('is-open');
  // While a menu grows or sinks it carries its own backing (see .is-moving in style.css); the island glass catches up after.
  const movingTimers = new WeakMap();
  function setIslandMenuOpen(menu, open) {
    if (islandMenuOpen(menu) === open) return;
    menu.classList.add('is-moving');
    clearTimeout(movingTimers.get(menu));
    movingTimers.set(menu, setTimeout(() => menu.classList.remove('is-moving'), 450));
    menu.classList.toggle('is-open', open);
  }
  function placeIslandMenu(menu, centerX, width, { align } = {}) {
    const stage = menu.parentElement;
    const composerEl = document.querySelector('.composer');
    const composer = composerEl.getBoundingClientRect();
    const css = getComputedStyle(stage);
    const fillet = parseFloat(css.getPropertyValue('--menu-fillet'));
    const composerR = Math.min(parseFloat(getComputedStyle(composerEl).borderTopLeftRadius) || 20, composer.width / 2, composer.height / 2);
    stage.style.bottom = `${window.innerHeight - composer.top - 1 - parseFloat(css.getPropertyValue('--menu-root'))}px`;
    if (width) menu.style.width = `${width}px`;
    const menuWidth = menu.offsetWidth;
    const minLeft = Math.max(composer.left, 10);
    const maxLeft = Math.max(minLeft, Math.min(composer.right, window.innerWidth - 10) - menuWidth);
    const snap = composerR + 14;
    let left;
    if (align === 'left') left = minLeft;
    else if (align === 'right') left = maxLeft;
    else {
      left = Math.max(minLeft, Math.min(centerX - menuWidth / 2, maxLeft));
      if (left - minLeft < snap) left = minLeft;
      else if (maxLeft - left < snap) left = maxLeft;
    }
    stage.dataset.edge = Math.abs(left - composer.left) < 1.5 ? 'left' : Math.abs(left + menuWidth - composer.right) < 1.5 ? 'right' : 'center';
    stage.style.left = `${left - fillet}px`;
    stage.style.right = 'auto';
    stage.style.setProperty('--bud-x', `${centerX - left}px`);
  }
  /** The @ and / lists run nearly the composer's width, centred on it; the fillets need ~28px of composer edge on each side. */
  function placeListMenu(menu) {
    const composer = document.querySelector('.composer').getBoundingClientRect();
    placeIslandMenu(menu, composer.left + composer.width / 2, Math.max(180, composer.width - 56));
  }
  /** Arrow keys, Home/End, Escape and Tab for a menu whose rows are `.model-option` buttons. */
  function menuKeys(menu, close) {
    menu.addEventListener('keydown', (event) => {
      const items = [...menu.querySelectorAll('.model-option')];
      const index = items.indexOf(document.activeElement);
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        items[(index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
      } else if (event.key === 'Home' || event.key === 'End') {
        event.preventDefault();
        items[event.key === 'Home' ? 0 : items.length - 1]?.focus();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        close({ refocus: true });
      } else if (event.key === 'Tab') close();
    });
  }
  // The lists belong to the text box: clicking one (or dragging its scrollbar) must not take the focus away and close it.
  const listMenu = (className, label) => {
    const menu = createIslandMenu(`list-menu ${className}`, label);
    menu.addEventListener('mousedown', (event) => event.preventDefault());
    return menu;
  };
  const mentionMenu = listMenu('mention-list', 'Files');
  let mentionHits = [];
  let mentionIndex = 0;

  // Codex actions come from the installed CLI, not a renderer-maintained list.
  // Reuse the existing autocomplete surface so slash preview inherits its
  // keyboard behavior, accessibility, and visual language without new chrome.
  let slashCommands = null;
  let slashHits = [];
  let slashIndex = 0;
  const slashMenu = listMenu('slash-list', 'Commands');

  function slashAtCaret() {
    if (promptInput.selectionStart !== promptInput.value.length || promptInput.selectionEnd !== promptInput.value.length) return null;
    return /^\/([^\s]*)$/.exec(promptInput.value);
  }
  function closeSlashMenu() { setIslandMenuOpen(slashMenu, false); slashHits = []; }
  function slashScore(command, query) {
    const q = query.toLowerCase();
    const name = command.name.toLowerCase();
    if (!q) return 1;
    if (name.startsWith(q)) return 100;
    if (name.includes(q)) return 80;
    const flat = `${name} ${command.description || ''}`.toLowerCase().replace(/[^a-z0-9]+/g, '');
    const needle = q.replace(/[^a-z0-9]+/g, '');
    if (flat.includes(needle)) return 60;
    let i = 0;
    for (const ch of flat) if (ch === needle[i]) i++;
    return i === needle.length ? 10 : 0;
  }
  function updateSlashMenu() {
    const match = slashAtCaret();
    if (!match) return closeSlashMenu();
    closeMentionMenu();
    // Asked fresh each time the menu opens: the CLIs gain commands (skills, plugins) without this panel reloading.
    if (slashCommands === null) slashCommands = [];
    if (!match[1] && !islandMenuOpen(slashMenu)) vscode.postMessage({ type: 'querySlashCommands' });
    // The picked provider's CLI only; Auto shows every CLI's commands.
    const pool = activeAgent === 'auto' ? slashCommands : slashCommands.filter((command) => command.panel || (command.agent || 'codex') === activeAgent);
    slashHits = pool.map((command) => [command, slashScore(command, match[1])]).filter(([, score]) => score > 0)
      .sort((a, b) => b[1] - a[1]).slice(0, 50).map(([command]) => command);
    slashIndex = Math.min(slashIndex, Math.max(0, slashHits.length - 1));
    slashMenu.replaceChildren(...slashHits.map((command, i) => {
      const item = document.createElement('div');
      item.className = 'mention-item' + (i === slashIndex ? ' is-active' : '');
      item.setAttribute('role', 'option');
      const name = document.createElement('span'); name.className = 'mention-name'; name.textContent = `/${command.name}`;
      const description = document.createElement('span'); description.className = 'model-option-hint'; description.textContent = `${command.panel ? 'Clanker' : AGENT_LABELS[command.agent] || 'Codex'}${command.description ? ` · ${command.description}` : ''}`;
      if (command.description) item.title = command.description; // the hint shows two lines; the rest on hover
      const copy = document.createElement('span'); copy.className = 'model-option-text'; copy.append(name, description);
      item.append(copy);
      item.addEventListener('mousedown', (event) => { event.preventDefault(); insertSlashCommand(command); });
      return item;
    }));
    if (!slashHits.length) { setIslandMenuOpen(slashMenu, false); return; }
    closeModelMenu(); closePermMenu();
    placeListMenu(slashMenu);
    setIslandMenuOpen(slashMenu, true);
    slashMenu.children[slashIndex]?.scrollIntoView({ block: 'nearest' }); // arrowing through a long list
  }
  function insertSlashCommand(command) {
    promptInput.value = `/${command.name} `;
    promptInput.selectionStart = promptInput.selectionEnd = promptInput.value.length;
    closeSlashMenu();
    promptInput.dispatchEvent(new Event('input'));
    promptInput.focus();
  }

  function requestWorkspaceFiles() { if (workspaceFiles === null) { workspaceFiles = []; vscode.postMessage({ type: 'queryFiles' }); } }
  promptInput.addEventListener('focus', requestWorkspaceFiles, { once: true });
  function mentionAtCaret() { return /(^|\s)@([^\s@]*)$/.exec(promptInput.value.slice(0, promptInput.selectionStart)); }
  function fuzzyScore(file, query) {
    if (!query) return 1;
    const f = file.toLowerCase();
    const q = query.toLowerCase();
    const base = f.slice(f.lastIndexOf('/') + 1);
    if (base.startsWith(q)) return 100 - base.length / 100;
    if (base.includes(q)) return 60;
    if (f.includes(q)) return 30;
    let i = 0;
    for (const ch of f) if (ch === q[i]) i++;
    return i === q.length ? 10 - f.length / 1000 : 0;
  }
  function closeMentionMenu() { setIslandMenuOpen(mentionMenu, false); mentionHits = []; }
  function updateMentionMenu() {
    const match = mentionAtCaret();
    if (!match) return closeMentionMenu();
    requestWorkspaceFiles();
    mentionHits = workspaceFiles.map((file) => [file, fuzzyScore(file, match[2])]).filter(([, score]) => score > 0)
      .sort((a, b) => b[1] - a[1]).slice(0, 8).map(([file]) => file);
    mentionIndex = Math.min(mentionIndex, Math.max(0, mentionHits.length - 1));
    mentionMenu.replaceChildren(...mentionHits.map((file, i) => {
      const item = document.createElement('div');
      item.className = 'mention-item' + (i === mentionIndex ? ' is-active' : '');
      item.setAttribute('role', 'option');
      const slash = file.lastIndexOf('/');
      const ext = file.slice(file.lastIndexOf('.') + 1).toLowerCase();
      item.dataset.ext = ext;
      item.innerHTML = FILE_ICONS[FILE_KIND[ext] || 'doc'];
      const name = document.createElement('span'); name.className = 'mention-name'; name.textContent = file.slice(slash + 1);
      const dir = document.createElement('span'); dir.className = 'mention-dir'; dir.textContent = slash > 0 ? file.slice(0, slash) : '';
      item.append(name, dir);
      item.addEventListener('mousedown', (event) => { event.preventDefault(); insertMentions([file], true); });
      return item;
    }));
    if (!mentionHits.length) { setIslandMenuOpen(mentionMenu, false); return; }
    closeModelMenu(); closePermMenu();
    placeListMenu(mentionMenu);
    setIslandMenuOpen(mentionMenu, true);
    mentionMenu.children[mentionIndex]?.scrollIntoView({ block: 'nearest' });
  }
  function insertMentions(files, replaceQuery, dropId) {
    if (!files.length) return;
    const caret = promptInput.selectionStart;
    const match = replaceQuery ? mentionAtCaret() : null;
    const start = match ? caret - match[2].length - 1 : caret;
    const before = promptInput.value.slice(0, start);
    const lead = before && !/\s$/.test(before) ? ' ' : '';
    const token = lead + files.map(file => `@${file} `).join('');
    promptInput.value = before + token + promptInput.value.slice(caret);
    promptInput.selectionStart = promptInput.selectionEnd = start + token.length;
    for (const file of files) mentioned.add(file);
    closeMentionMenu();
    promptInput.dispatchEvent(new CustomEvent('input', { detail: { dropId } }));
    promptInput.focus();
  }
  function renderMentions() {
    for (const file of mentioned) if (!promptInput.value.includes(`@${file}`)) mentioned.delete(file);
    mentionStrip.replaceChildren(...[...mentioned].map((file) => {
      const chip = document.createElement('span');
      chip.className = 'mention-chip';
      chip.innerHTML = fileBadge(file, undefined, { explicit: true }) || '';
      const remove = document.createElement('button');
      remove.type = 'button'; remove.textContent = '×'; remove.title = `Remove @${file}`;
      remove.addEventListener('click', () => {
        promptInput.value = promptInput.value.split(`@${file} `).join('').split(`@${file}`).join('');
        promptInput.dispatchEvent(new Event('input'));
      });
      chip.append(remove);
      chip.querySelector('.file-badge')?.addEventListener('click', () => vscode.postMessage({ type: 'openFile', path: file }));
      return chip;
    }));
    renderSuggestedFile();
  }
  promptInput.addEventListener('input', () => { mentionIndex = 0; slashIndex = 0; renderMentions(); updateMentionMenu(); updateSlashMenu(); });
  promptInput.addEventListener('keyup', (event) => { if (event.key !== 'Escape') updateSlashMenu(); });
  promptInput.addEventListener('mouseup', updateSlashMenu);
  promptInput.addEventListener('blur', () => setTimeout(() => { closeMentionMenu(); closeSlashMenu(); }, 120));
  promptInput.addEventListener('keydown', (event) => {
    if (islandMenuOpen(mentionMenu) && mentionHits.length) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        mentionIndex = (mentionIndex + (event.key === 'ArrowDown' ? 1 : -1) + mentionHits.length) % mentionHits.length;
        updateMentionMenu();
        return;
      }
      if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) {
        event.preventDefault(); event.stopImmediatePropagation();
        insertMentions([mentionHits[mentionIndex]], true);
        return;
      }
      if (event.key === 'Escape') { event.preventDefault(); closeMentionMenu(); return; }
    }
    if (event.key === 'Backspace' && promptInput.selectionStart === promptInput.selectionEnd) {
      const before = promptInput.value.slice(0, promptInput.selectionStart);
      const token = /(?:^|\s)(@([^\s@]+) ?)$/.exec(before);
      if (token && mentioned.has(token[2])) {
        event.preventDefault();
        const start = before.length - token[1].length;
        promptInput.value = before.slice(0, start) + promptInput.value.slice(before.length);
        promptInput.selectionStart = promptInput.selectionEnd = start;
        promptInput.dispatchEvent(new Event('input'));
      }
    }
  });
  promptInput.addEventListener('keydown', (event) => {
    if (!islandMenuOpen(slashMenu) || !slashHits.length) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault(); event.stopImmediatePropagation();
      slashIndex = (slashIndex + (event.key === 'ArrowDown' ? 1 : -1) + slashHits.length) % slashHits.length;
      updateSlashMenu();
      return;
    }
    if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); closeSlashMenu(); return; }
    if (event.key === 'Tab') {
      event.preventDefault(); event.stopImmediatePropagation(); insertSlashCommand(slashHits[slashIndex]);
    } else if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault(); event.stopImmediatePropagation();
      promptInput.value = `/${slashHits[slashIndex].name}`;
      closeSlashMenu();
      sendPrompt({ steer: event.ctrlKey || event.metaKey });
    }
  });
  // ---------- Model picker: a pill in the composer, menu opens above it ----------
  // The menu and its two fillets share one goo-filtered stage (#msg-goo, as the bubble
  // dock), so the menu grows out of the composer's top edge and rests fused to it.
  const modelMenu = createIslandMenu('', 'Model');
  modelMenu.id = 'modelMenu';

  // A small shield after the model's name while Auto-Verify is on, so it is never on without you seeing it.
  const verifyMark = document.createElement('span');
  verifyMark.className = 'model-picker-verify';
  verifyMark.title = 'Auto-Verify is on';
  verifyMark.innerHTML = VERIFY_SVG;
  modelPickerBtn.querySelector('.model-picker-chevron').before(verifyMark);
  function renderVerify() {
    modelPickerBtn.classList.toggle('has-verify', autoVerify);
    for (const row of modelMenu.querySelectorAll('.model-verify')) {
      row.setAttribute('aria-checked', String(autoVerify));
      row.querySelector('.model-option-hint').textContent = !autoVerify ? 'Check the work after every change, for every model'
        : verifyCommand ? `Runs "${verifyCommand}" after every change` : "Runs the project's own checks after every change";
    }
  }
  renderVerify();

  const optionFor = (id) => MODEL_OPTIONS.find((option) => option.id === id) || availableModels.find((option) => option.id === id);
  const brandOf = (option) => option.agent; // one mark and accent per company: Opus looks like any Claude model
  const iconFor = (brand) => (brand === 'auto' ? autoIcon() : AGENT_ICONS[brand] || '');
  function quotaText(agent) {
    const quota = lastQuotas[agent];
    return typeof quota?.remaining === 'number' ? `${Math.round(quota.remaining)}% ${quota.windowLabel || ''}`.trim() : '';
  }

  function selectModel(modelId, { notifyExtension = true } = {}) {
    const option = optionFor(modelId);
    if (!option) { pendingModelId = modelId; return; }
    pendingModelId = null;
    activeModelId = option.id;
    activeAgent = option.agent;
    publishAtlasCatalog();
    if (notifyExtension) {
      routingMode = option.id === 'auto' ? 'auto' : 'manual';
      vscode.postMessage({ type: 'setRoutingMode', mode: routingMode });
    }
    modelPickerBtn.dataset.agent = option.agent;
    modelPickerBtn.dataset.brand = brandOf(option);
    modelPickerBtn.querySelector('.model-picker-icon').innerHTML = iconFor(brandOf(option));
    renderRouting();
    if (editingQueue && editingQueue.turn.modelId !== option.id) editingQueue.modelTouched = true;
    if (scheduleChoice === false || (editingQueue?.taskId && scheduleTimer.mode === 'reset' && (optionFor(editingQueue.turn.modelId)?.agent !== option.agent || (option.agent === 'gemini' && editingQueue.turn.modelId !== option.id)))) scheduleChoice = null;
    refreshScheduleDefault(); // on if this model is out of usage; the placeholder names it
    renderPermission();
    if (islandMenuOpen(slashMenu)) updateSlashMenu();
    try { vscode.setState({ ...(vscode.getState() || {}), modelId: option.id }); } catch {}
    // Picking a model only retargets the next message; it never reveals the
    // real terminal (that's the dedicated Terminal button).
    if (notifyExtension) {
      modelPickerBtn.dispatchEvent(new Event('clanker:model-change'));
      vscode.postMessage({ type: 'setModel', modelId: option.id });
    }
  }

  function renderModelMenu() {
    const current = optionFor(activeModelId);
    const visibleIds = new Set([...MODEL_OPTIONS.map((option) => option.id), current?.id]);
    const options = availableModels.length ? [MODEL_OPTIONS[0], ...availableModels.filter((option) => visibleIds.has(option.id))] : MODEL_OPTIONS;
    const groups = [['auto', options.filter((option) => option.agent === 'auto')], ...AGENT_IDS.map((agent) => [agent, options.filter((option) => option.agent === agent)])];
    modelMenu.replaceChildren();
    for (const [agent, options] of groups) {
      if (!options.length) continue;
      const group = document.createElement('div');
      group.className = 'model-group';
      group.setAttribute('role', 'group');
      if (agent !== 'auto') {
        const head = document.createElement('div');
        head.className = 'model-group-head';
        const name = document.createElement('span');
        name.textContent = AGENT_NAMES[agent] || agent;
        const quota = document.createElement('span');
        quota.className = 'model-group-quota';
        quota.textContent = quotaText(agent);
        head.append(name, quota);
        group.setAttribute('aria-label', name.textContent);
        group.appendChild(head);
      }
      for (const option of options) {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'model-option';
        item.dataset.modelId = option.id;
        item.dataset.agent = option.agent;
        item.dataset.brand = brandOf(option);
        item.setAttribute('role', 'option');
        item.setAttribute('aria-selected', String(option.id === activeModelId));
        item.innerHTML = `<span class="model-option-icon">${iconFor(brandOf(option))}</span><span class="model-option-text"><span class="model-option-label"></span>${option.hint ? '<span class="model-option-hint"></span>' : ''}</span><svg class="model-option-check" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m3.5 8.5 3 3 6-7" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
        item.querySelector('.model-option-label').textContent = option.label;
        if (option.hint) item.querySelector('.model-option-hint').textContent = option.hint;
        if (modelPromptIds.has(option.id)) {
          const note = document.createElement('span');
          note.className = 'model-option-note';
          note.title = 'Your own prompt is sent with every message to this model (Settings > Models)';
          note.innerHTML = NOTE_SVG;
          item.querySelector('.model-option-check').before(note);
        }
        item.addEventListener('click', () => {
          closeModelMenu();
          selectModel(option.id);
        });
        group.appendChild(item);
      }
      modelMenu.appendChild(group);
    }
    // Auto-Verify applies to every model, so it sits under all of them rather than inside one group.
    const footer = document.createElement('div');
    footer.className = 'model-group model-footer';
    const verify = document.createElement('button');
    verify.type = 'button';
    verify.className = 'model-verify';
    verify.setAttribute('role', 'switch');
    verify.innerHTML = `<span class="model-verify-icon">${VERIFY_SVG}</span><span class="model-option-text"><span class="model-option-label">Auto-Verify</span><span class="model-option-hint">Check the work after every change, for every model</span></span><span class="model-verify-switch" aria-hidden="true"></span>`;
    verify.addEventListener('click', () => setAutoVerify(!autoVerify));
    footer.appendChild(verify);
    modelMenu.appendChild(footer);
    renderRouting();
    renderVerify();
  }

  function setRoutingMode(mode, connected = routingConnected) {
    routingMode = mode === 'auto' ? 'auto' : 'manual';
    routingConnected = connected;
    renderRouting();
  }
  function renderRouting() {
    for (const row of modelMenu.querySelectorAll('.model-option')) {
      row.setAttribute('aria-selected', String(row.dataset.modelId === activeModelId));
      if (row.dataset.modelId === 'auto') {
        row.querySelector('.model-option-hint').textContent = 'Picks a model for each task';
        row.title = routingConnected.local || routingConnected.localDecision || routingConnected.cloudflare || routingConnected.groq
          ? 'Router chooses a favorite for each message; local fallback if unavailable'
          : 'Chooses a favorite locally; connect an AI router in Settings';
      }
    }
    const option = optionFor(activeModelId);
    if (option) {
      // Hide a redundant family prefix or trailing pool tag when narrow; never hide the model's own name.
      const label = modelPickerBtn.querySelector('.model-picker-label');
      const familyMatch = /^((?:Claude|Gemini|Codex|Copilot|GPT(?:-[\w.]+)?)\s+)(.+)$/i.exec(option.label);
      const qualifierMatch = !familyMatch && /^(.+?)(\s+\([^)]+\))$/.exec(option.label);
      label.replaceChildren();
      if (familyMatch || qualifierMatch) {
        const span = document.createElement('span');
        span.className = 'model-picker-family';
        span.textContent = familyMatch ? familyMatch[1] : qualifierMatch[2];
        label.append(...(familyMatch ? [span, familyMatch[2]] : [qualifierMatch[1], span]));
      } else label.textContent = option.label;
      modelPickerBtn.querySelector('.model-picker-icon').innerHTML = iconFor(brandOf(option));
      modelPickerBtn.title = `Model: ${option.label}`;
    }
  }

  const placeModelMenu = () => {
    const rect = barAnchor(modelPickerBtn).getBoundingClientRect();
    placeIslandMenu(modelMenu, rect.left + rect.width / 2, undefined, { align: 'left' });
  };
  const menuOpen = () => islandMenuOpen(modelMenu);
  function openModelMenu() {
    closeMentionMenu(); closeSlashMenu(); closePermMenu(); closePlusMenu(); setIslandMenuOpen(scheduleMenu, false);
    renderModelMenu();
    placeModelMenu();
    setIslandMenuOpen(modelMenu, true);
    modelPickerBtn.setAttribute('aria-expanded', 'true');
    (modelMenu.querySelector('.model-option[aria-selected="true"]') || modelMenu.querySelector('.model-option'))?.focus({ preventScroll: true });
  }
  function closeModelMenu({ refocus = false } = {}) {
    if (!menuOpen()) return;
    setIslandMenuOpen(modelMenu, false);
    modelPickerBtn.setAttribute('aria-expanded', 'false');
    if (refocus) modelPickerBtn.focus();
  }
  modelPickerBtn.addEventListener('click', () => (menuOpen() ? closeModelMenu() : openModelMenu()));
  menuKeys(modelMenu, closeModelMenu);

  const PLUS_ICONS = {
    lock: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><rect x="3" y="7" width="10" height="7" rx="1.5"/><path d="M5 7V5a3 3 0 0 1 6 0v2m-3 3v1.5"/></svg>',
    skill: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.2 9.4 6.6 13.8 8 9.4 9.4 8 13.8 6.6 9.4 2.2 8 6.6 6.6z"/></svg>',
    file: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.5 2.5H4.8A1.3 1.3 0 0 0 3.5 3.8v8.4a1.3 1.3 0 0 0 1.3 1.3h6.4a1.3 1.3 0 0 0 1.3-1.3V5.5z"/><path d="M9.5 2.5v3h3"/></svg>',
    sketch: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.6 10.6c1.5-3.4 3.4-6.4 4.3-5.9.9.5-.5 4.9.5 5.4s2.7-4.2 3.7-3.7c.9.5-.1 3.7.9 4.1.7.3 1.6-.6 2.2-1.5"/></svg>',
    folder: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.2 4.5A1.3 1.3 0 0 1 3.5 3.2h2.7l1.3 1.5h5a1.3 1.3 0 0 1 1.3 1.3v5.5a1.3 1.3 0 0 1-1.3 1.3h-9a1.3 1.3 0 0 1-1.3-1.3z"/></svg>',
    mcp: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 2.5v3M10 2.5v3M4.5 5.5h7v2.2a3.5 3.5 0 0 1-7 0zM8 11.2v2.3"/></svg>',
    plugin: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1"/><rect x="9" y="2.5" width="4.5" height="4.5" rx="1"/><rect x="2.5" y="9" width="4.5" height="4.5" rx="1"/><path d="M11.25 9v4.5M9 11.25h4.5"/></svg>',
    branch: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="5" cy="3.5" r="1.5"/><circle cx="5" cy="12.5" r="1.5"/><circle cx="11.5" cy="6.5" r="1.5"/><path d="M5 5v6M5 10.5c0-2 6.5-1.2 6.5-2.5"/></svg>',
    sliders: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><path d="M3 5h6M12 5h1M3 11h1M7 11h6"/><circle cx="10.5" cy="5" r="1.5"/><circle cx="5.5" cy="11" r="1.5"/></svg>',
  };
  let plusCatalog = { favorites: [], skills: [], extensions: { mcps: [], plugins: [] } };
  let plusCatalogLoaded = false;
  const plusMenu = createIslandMenu('plus-menu', 'Add skills, files and tools');
  plusMenu.id = 'plusMenu';
  const plusMenuOpen = () => islandMenuOpen(plusMenu);
  const placePlusMenu = () => {
    const rect = attachBtn.getBoundingClientRect();
    placeIslandMenu(plusMenu, rect.left + rect.width / 2, undefined, { align: 'left' });
  };
  // A skill chip is built like a photo chip: a tile (the skill's own icon or monogram, in the same violet tile the + menu and
  // pins use), then its name over a one-word caption, so the two kinds of attachment line up in the strip and in the bubble.
  function syncAutoSkillChips(skills = plusCatalog.skills) {
    if (!Array.isArray(skills) || !skills.length) return;
    const byName = new Map(skills.map((s) => [s.name, s]));
    for (const chip of transcriptEl.querySelectorAll('.skill-chip.is-auto[data-skill]')) {
      const info = byName.get(chip.dataset.skill);
      if (info && typeof info.autoMatch === 'boolean') {
        setAutoSkillChipExcluded(chip, !info.autoMatch);
      }
    }
  }
  function setAutoSkillChipExcluded(chip, excluded) {
    const name = chip.dataset.skill || '';
    chip.classList.toggle('is-excluded', excluded);
    const caption = chip.querySelector('.attachment-meta');
    if (caption) {
      if (excluded) {
        caption.textContent = 'Excluded from Auto';
      } else {
        caption.replaceChildren();
        const tag = document.createElement('span');
        tag.className = 'skill-chip-auto-tag';
        tag.textContent = 'Auto';
        caption.append(tag, ' Skill');
      }
    }
    const btn = chip.querySelector('.skill-chip-exclude');
    if (btn) {
      btn.classList.toggle('is-undo', excluded);
      btn.textContent = excluded ? 'Undo' : '×';
      const label = excluded ? `Re-enable ${name} for Auto Skill Matcher` : `Exclude ${name} from Auto Skill Matcher`;
      btn.title = label;
      btn.setAttribute('aria-label', label);
    }
  }
  function skillChip(name, removable, { auto = null } = {}) {
    const chip = document.createElement('div');
    const isAuto = Boolean(auto);
    chip.className = `attachment-chip skill-chip${isAuto ? ' is-auto' : ''}`;
    chip.dataset.skill = name;
    const catalogSkill = plusCatalog.skills.find(skill => skill.name === name);
    const description = catalogSkill?.description;
    if (isAuto) {
      const pct = Number.isFinite(auto?.confidence) ? ` (${Math.round(auto.confidence * 100)}% match)` : '';
      chip.title = description ? `Auto-attached skill${pct} · ${name}: ${description}` : `Auto-attached skill${pct} · ${name}`;
    } else {
      chip.title = description ? `${name}: ${description}` : `use skill ${name}`;
    }
    const mark = skillMark(name);
    mark.classList.add('skill-chip-mark');
    const label = document.createElement('span');
    label.className = 'attachment-label';
    const title = document.createElement('span');
    title.className = 'attachment-name';
    title.textContent = name;
    const caption = document.createElement('span');
    caption.className = 'attachment-meta';
    if (isAuto) {
      const tag = document.createElement('span');
      tag.className = 'skill-chip-auto-tag';
      tag.textContent = 'Auto';
      caption.append(tag, ' Skill');
    } else {
      caption.textContent = 'Skill';
    }
    label.append(title, caption);
    chip.append(mark, label);
    if (removable) {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'attachment-remove';
      remove.textContent = '×';
      remove.setAttribute('aria-label', `Remove skill ${name}`);
      remove.onclick = () => {
        selectedSkills = selectedSkills.filter(skill => skill !== name);
        renderAttachments();
        renderComposerState();
        promptInput.focus();
      };
      chip.append(remove);
    } else if (isAuto) {
      const exclude = document.createElement('button');
      exclude.type = 'button';
      exclude.className = 'skill-chip-exclude';
      exclude.onclick = (event) => {
        event.stopPropagation();
        const nextExcluded = !chip.classList.contains('is-excluded');
        setAutoSkillChipExcluded(chip, nextExcluded);
        vscode.postMessage({ type: 'setSkillAutoMatch', name, enabled: !nextExcluded });
      };
      chip.append(exclude);
      setAutoSkillChipExcluded(chip, catalogSkill ? catalogSkill.autoMatch === false : false);
    }
    return chip;
  }
  function attachSkill(name) {
    if (!selectedSkills.includes(name)) selectedSkills.push(name);
    renderAttachments();
    renderComposerState();
  }
  function consumeSkillShortcut(submitting = false) {
    let match;
    while ((match = /^[$/]([^\s/]+)(\s+|$)/.exec(promptInput.value))) {
      if (!match[2] && !submitting) break;
      if (!plusCatalog.skills.some(skill => skill.name === match[1])) break;
      const start = promptInput.selectionStart, end = promptInput.selectionEnd;
      promptInput.value = promptInput.value.slice(match[0].length);
      promptInput.setSelectionRange(Math.max(0, start - match[0].length), Math.max(0, end - match[0].length));
      attachSkill(match[1]);
      closeSlashMenu();
    }
  }
  promptInput.addEventListener('focus', () => {
    if (!plusCatalogLoaded) vscode.postMessage({ type: 'requestSkills' });
  }, { once: true });
  promptInput.addEventListener('input', event => { if (!event.isComposing) consumeSkillShortcut(); });

  // The + menu is the directory of everything the composer can do: its controls, the attach and CLI actions, and every skill.
  // Each row runs its item; the pin on its right puts the item in the bar or takes it out, and the menu stays open.
  const openSkillSettings = () => {
    openModal(settingsModal);
    chatSettings.focusSkills();
    vscode.postMessage({ type: 'requestSkills' });
  };
  const PLUS_ACTIONS = [
    { id: 'files', label: 'Attach files…', icon: PLUS_ICONS.file, run: () => vscode.postMessage({ type: 'pickAttachments', chatId: currentChatId }) },
    { id: 'sketch', label: 'Sketch', sub: () => 'Draw a sketch', icon: PLUS_ICONS.sketch, run: openSketch },
    { id: 'addMcp', label: 'Add MCP server…', icon: PLUS_ICONS.mcp, run: () => vscode.postMessage({ type: 'addMcpServerFlow' }) },
    { id: 'extensions', label: 'Plugins & MCPs…', icon: PLUS_ICONS.plugin, run: () => vscode.postMessage({ type: 'manageCliExtensions' }),
      sub: () => { const ext = plusCatalog.extensions || {}; return (ext.mcps?.length || ext.plugins?.length) ? `${ext.mcps?.length || 0} MCP · ${ext.plugins?.length || 0} plugins` : ''; } },
    { id: 'worktree', label: 'Git worktree…', icon: PLUS_ICONS.branch, run: () => vscode.postMessage({ type: 'worktreeMenu' }) },
    { id: 'manageSkills', label: 'Manage skills & icons…', icon: PLUS_ICONS.sliders, run: openSkillSettings, sub: () => (plusCatalog.skills?.length ? String(plusCatalog.skills.length) : '') },
  ];
  // A skill without an icon of its own is drawn as its abbreviation: the first letters of its first two words.
  function skillAbbreviation(name) {
    const words = String(name || '').split(/[-_\s.]+/).filter((word) => word && !/^\d+$/.test(word));
    if (!words.length) return String(name || '?').slice(0, 2).toUpperCase();
    return words.length === 1 ? words[0].charAt(0).toUpperCase() + words[0].charAt(1).toLowerCase() : (words[0].charAt(0) + words[1].charAt(0)).toUpperCase();
  }
  // What an item is, at a glance: a skill sits in a violet tile (its icon or its abbreviation), an MCP action in a teal one, a
  // plugin action in an amber one; Clanker's own controls and tools stay bare glyphs. The + menu headers carry the same swatch.
  const PIN_KINDS = { skill: 'Skill', mcp: 'MCP', plugin: 'Plugins' };
  const pinKind = (id) => (String(id).startsWith('skill:') ? 'skill' : id === 'addMcp' ? 'mcp' : id === 'extensions' ? 'plugin' : '');
  function kindTile(kind, svg) {
    const tile = document.createElement('span');
    tile.className = 'kind-tile';
    tile.dataset.kind = kind;
    tile.setAttribute('aria-hidden', 'true');
    tile.innerHTML = svg;
    return tile;
  }
  function skillMark(name) {
    const svg = plusCatalog.skills.find((skill) => skill.name === name)?.iconSvg;
    const mark = document.createElement('span');
    mark.className = 'skill-mark kind-tile';
    mark.dataset.kind = 'skill';
    mark.setAttribute('aria-hidden', 'true');
    if (svg) mark.innerHTML = svg;
    else { mark.classList.add('is-monogram'); mark.textContent = skillAbbreviation(name); }
    return mark;
  }
  function renderPlusMenu() {
    const pinnedCount = (ids) => ids.filter(isPinned).length;
    const makeHead = (title, meta = '', kinds = []) => {
      const head = document.createElement('div');
      head.className = 'model-group-head';
      const t = document.createElement('span');
      t.textContent = title;
      // The legend for the tiles: a swatch per kind this group holds, named, so the bar's colours are learned where pins are made.
      // A group of one kind gets its swatch before the title; a mixed group names each kind after it.
      for (const kind of kinds) {
        const key = document.createElement('span');
        key.className = 'kind-key';
        key.dataset.kind = kind;
        key.setAttribute('aria-hidden', 'true'); // decorative: each tile's tooltip names its kind
        if (kinds.length > 1) { key.dataset.label = PIN_KINDS[kind]; t.append(key); } else { key.classList.add('is-lead'); t.prepend(key); }
      }
      head.append(t);
      if (meta) {
        const m = document.createElement('span');
        m.className = 'model-group-quota';
        m.textContent = meta;
        head.append(m);
      }
      return head;
    };
    const makeRow = ({ pin, icon, label, sub = '', title = '', disabled = false, localOnly = false, data = {}, onPick }) => {
      const row = document.createElement('div');
      row.className = 'plus-row';
      row.setAttribute('role', 'presentation');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'model-option plus-option';
      btn.setAttribute('role', 'option');
      if (title) btn.title = title;
      if (disabled) btn.setAttribute('aria-disabled', 'true');
      for (const [k, v] of Object.entries(data)) btn.dataset[k] = v;
      const ic = document.createElement('span');
      ic.className = 'plus-option-icon';
      if (icon instanceof Node) ic.append(icon); else ic.innerHTML = icon || PLUS_ICONS.skill;
      const name = document.createElement('span');
      name.className = 'plus-option-label';
      name.textContent = label;
      if (sub) {
        const s = document.createElement('span');
        s.className = 'plus-option-sub';
        s.textContent = sub;
        name.append(s);
      }
      btn.append(ic, name);
      btn.addEventListener('click', (event) => {
        if (disabled || (localOnly && !event.isTrusted)) return;
        closePlusMenu();
        onPick();
      });
      row.append(btn);
      if (pin) row.append(pinToggle(pin, label));
      return row;
    };
    const group = (title, ids, rows, kinds = []) => {
      const el = document.createElement('div');
      el.className = 'model-group';
      const count = pinnedCount(ids);
      el.append(makeHead(title, count ? `${count} pinned` : '', kinds), ...rows);
      return el;
    };

    const controls = composerControls().map((item) => makeRow({
      pin: item.id, icon: item.icon(), label: item.label, sub: item.sub(), title: item.title?.() || '', disabled: item.disabled?.() || false,
      data: { plusControl: item.id }, onPick: item.run,
    }));
    for (const row of controls) {
      const agent = row.firstChild.dataset.plusControl === 'model' && modelPickerBtn.dataset.agent;
      if (agent) row.querySelector('.plus-option-icon').dataset.agent = agent;
    }
    const actions = PLUS_ACTIONS.map((item) => makeRow({ pin: item.id, icon: pinKind(item.id) ? kindTile(pinKind(item.id), item.icon) : item.icon, label: item.label, sub: item.sub?.() || '', data: { plusAction: item.id }, onPick: item.run }));
    actions.splice(1, 0, makeRow({
      icon: PLUS_ICONS.lock, label: 'Secure Text Transfer…', sub: 'Encrypt to a file',
      localOnly: true, data: { plusAction: 'secureTransfer' },
      onPick: () => vscode.postMessage({ type: 'openSecureTransfer' }),
    }));

    // Pinned skills first, in the bar's order, then the rest as the catalogue lists them.
    const pinnedNames = [...composerLayout.pins, ...composerLayout.pinsRight].filter((id) => id.startsWith('skill:')).map((id) => id.slice(6));
    const skills = [
      ...pinnedNames.map((name) => plusCatalog.skills.find((skill) => skill.name === name)).filter(Boolean),
      ...plusCatalog.skills.filter((skill) => !pinnedNames.includes(skill.name)),
    ];
    const skillRows = skills.map((skill) => makeRow({
      pin: `skill:${skill.name}`, icon: skillMark(skill.name), label: skill.name, title: skill.description || `use skill ${skill.name}`,
      data: { skill: skill.name }, onPick: () => { attachSkill(skill.name); promptInput.focus(); },
    }));
    if (!skillRows.length) {
      skillRows.push(makeRow({
        icon: PLUS_ICONS.skill, label: plusCatalogLoaded ? 'No skills found' : 'Loading skills…', sub: plusCatalogLoaded ? 'Manage skills' : '',
        data: { plusAction: 'skills' }, disabled: !plusCatalogLoaded, onPick: openSkillSettings,
      }));
    }
    plusMenu.replaceChildren(
      group('Composer', composerControls().map((item) => item.id), controls),
      group('Attach & CLI tools', PLUS_ACTIONS.map((item) => item.id), actions, ['mcp', 'plugin']),
      group('Skills', skills.map((skill) => `skill:${skill.name}`), skillRows, ['skill']),
    );
  }
  function atlasItems() {
    const skills = plusCatalog.skills.map(s => [`skill:${s.name}`, s.name, 'Attach skill']);
    const commands = (slashCommands || []).filter(c => c.panel || activeAgent === 'auto' || c.agent === activeAgent)
      .map(c => [`cmd:${c.agent}:${c.name}`, '/' + c.name, (c.panel ? 'Clanker' : c.agent) + ' · ' + (c.description || '')]);
    return [...COMPOSER_FEATURES, ...skills, ...commands];
  }

  function publishAtlasCatalog() {
    if (atlasConnected) vscode.postMessage({ type: 'atlasCatalog', features: atlasItems() });
  }

  function useAtlasFeature(id) {
    if (id === 'connected') {
      atlasConnected = true;
      publishAtlasCatalog();
      vscode.postMessage({ type: 'requestSkills' });
      vscode.postMessage({ type: 'querySlashCommands' });
      return;
    }
    if (id === 'disconnected') { atlasConnected = false; return; }
    const item = atlasItems().find(([key]) => key === id);
    if (!item) return;
    const report = text => vscode.postMessage({ type: 'atlasFeedback', text });
    const control = [...composerControls(), ...PLUS_ACTIONS].find(c => c.id === id);
    if (control?.disabled?.()) return report(control.title?.() || `${item[1]} is unavailable in this chat.`);
    report(item[1] + ' · ' + item[2]);
    if (control) return control.run();
    if (id.startsWith('skill:')) { attachSkill(id.slice(6)); promptInput.focus(); return; }
    if (id === 'plus' || id === 'skills') return openPlusMenu();
    if (id === 'queue') { queuePinned = true; renderQueue(); openModal(queueModal); return; }
    if (id === 'steer') return sendPrompt({ steer: true });
    if (id === 'stop' || id === 'send') {
      const button = id === 'stop' ? stopBtn : sendBtn;
      if (button.disabled || button.hidden) return report(item[1] + ' is unavailable in this chat.');
      button.click();
      return;
    }
    promptInput.focus();
    if (id === 'preview' || id === 'quote') {
      const target = id === 'preview' ? document.querySelector('.attachment-strip .attachment-chip') : [...document.querySelectorAll('.msg-actions button[title="Answer this message"]')].at(-1);
      if (target) target.click();
      else report(id === 'preview' ? 'Attach a file to preview or mark up.' : 'Select message text or an editor selection to quote.');
      return;
    }
    const command = id.startsWith('cmd:') ? item[1] : ['verify', 'architect', 'undo', 'loop', 'remote-control', 'review', 'hooks', 'memory', 'init', 'agent', 'tasks', 'trust'].includes(id) ? '/' + id : '';
    if (command || id === 'slash') {
      if (promptInput.value.trim()) return report('The current draft is open. Use / in an empty draft to select a command.');
      promptInput.value = command ? command + ' ' : '/';
    } else if (id === 'mention') promptInput.setRangeText(' @', promptInput.selectionStart, promptInput.selectionEnd, 'end');
    else return;
    promptInput.dispatchEvent(new Event('input'));
  }

  function pinToggle(id, label) {
    const pin = document.createElement('button');
    pin.type = 'button';
    pin.className = 'plus-pin';
    pin.dataset.pin = id;
    pin.tabIndex = -1; // reached with → from its row, so ↑ and ↓ keep walking the rows
    pin.innerHTML = PIN_SVG;
    pin.syncPin = () => {
      const on = isPinned(id);
      pin.setAttribute('aria-pressed', String(on));
      pin.title = on ? `Unpin ${label} from the composer` : `Pin ${label} to the composer`;
      pin.setAttribute('aria-label', pin.title);
    };
    pin.syncPin();
    pin.addEventListener('click', (event) => {
      event.stopPropagation();
      setPinned(id, !isPinned(id));
    });
    return pin;
  }
  // → moves from a row to its pin, ← back; ↑ and ↓ from a pin continue from its row (menuKeys handles them next).
  plusMenu.addEventListener('keydown', (event) => {
    const active = document.activeElement;
    if (event.key === 'ArrowRight' && active?.classList.contains('plus-option')) {
      const pin = active.parentElement.querySelector('.plus-pin');
      if (pin) { event.preventDefault(); pin.focus(); }
    } else if (active?.classList.contains('plus-pin')) {
      const row = active.parentElement.querySelector('.plus-option');
      if (event.key === 'ArrowLeft') { event.preventDefault(); row.focus(); } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') row.focus();
    }
  });
  function openPlusMenu() {
    closeMentionMenu(); closeSlashMenu(); closeModelMenu(); closePermMenu(); setIslandMenuOpen(scheduleMenu, false);
    renderPlusMenu();
    placePlusMenu();
    setIslandMenuOpen(plusMenu, true);
    attachBtn.setAttribute('aria-expanded', 'true');
    vscode.postMessage({ type: 'requestSkills' });
    plusMenu.querySelector('.model-option')?.focus({ preventScroll: true });
  }
  function closePlusMenu({ refocus = false } = {}) {
    if (!plusMenuOpen()) return;
    setIslandMenuOpen(plusMenu, false);
    attachBtn.setAttribute('aria-expanded', 'false');
    if (refocus) attachBtn.focus();
  }
  attachBtn.addEventListener('click', (event) => {
    if (event.shiftKey) {
      closePlusMenu();
      vscode.postMessage({ type: 'pickAttachments', chatId: currentChatId });
      return;
    }
    if (plusMenuOpen()) closePlusMenu();
    else openPlusMenu();
  });
  menuKeys(plusMenu, closePlusMenu);

  document.addEventListener('pointerdown', (event) => {
    if (menuOpen() && !modelMenu.contains(event.target) && !modelPickerBtn.contains(event.target)) closeModelMenu();
    if (islandMenuOpen(permMenu) && !permMenu.contains(event.target) && !permBtn.contains(event.target)) closePermMenu();
    if (plusMenuOpen() && !plusMenu.contains(event.target) && !attachBtn.contains(event.target)) closePlusMenu();
  });
  window.addEventListener('resize', () => { closeModelMenu(); closePermMenu(); closePlusMenu(); });

  // ---------- Permission chip: what the model may do on this PC, switchable from the bar ----------
  // The mode a turn runs with is the model's own override (Settings > Models) when it has one, else the general setting.
  // The chip shows that effective mode; picking one changes the same thing it was read from, so nothing is hidden behind it.
  const permBtn = document.getElementById('permBtn');
  const planBtn = document.getElementById('planBtn');
  let planMode = false;
  function setPlanMode(on) {
    planMode = Boolean(on);
    if (planBtn) {
      planBtn.setAttribute('aria-pressed', String(planMode));
      planBtn.classList.toggle('is-active', planMode);
      planBtn.title = planMode ? 'Plan Mode ON (Alt+Shift+P): read-only planning before edits' : 'Plan Mode (Alt+Shift+P): read-only planning before edits';
    }
    composerEl.classList.toggle('is-plan', planMode);
    if (typeof fitComposerBar === 'function') fitComposerBar();
  }
  if (planBtn) planBtn.addEventListener('click', () => { setPlanMode(!planMode); promptInput.focus(); });
  const PERM_SVG = {
    ask: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.25" y="7" width="9.5" height="6.75" rx="1.8"/><path d="M5.25 7V5.25a2.75 2.75 0 0 1 5.5 0V7"/></svg>',
    auto: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 1.75 2.75 3.75v4c0 3 2.2 5.2 5.25 6.5 3.05-1.3 5.25-3.5 5.25-6.5v-4z"/><path d="M8.7 5.1 6.3 8.5h3.2l-2.2 2.6"/></svg>',
    // Warning triangle with exclamation mark (Lucide "triangle-alert", ISC), matching Codex / Claude Code Full Access indicators.
    fullAccess: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>',
  };
  const PERMISSIONS = [
    { id: 'ask', label: 'Ask', hint: 'Asks before risky actions. Gemini skips them instead of asking.' },
    { id: 'auto', label: 'Auto', hint: 'An automated safety check approves routine actions.' },
    { id: 'fullAccess', label: 'Full Access', hint: 'Runs commands and edits files on this PC without asking.' },
  ];
  let generalPermission = 'fullAccess';
  let modelPermissions = {}; // { [modelId]: { permissionMode } }, the per-model overrides
  const validPermission = (mode) => PERMISSIONS.some((entry) => entry.id === mode);
  const modelOverride = () => (validPermission(modelPermissions[activeModelId]?.permissionMode) ? modelPermissions[activeModelId].permissionMode : null);
  const effectivePermission = () => modelOverride() || generalPermission;
  const permMenu = createIslandMenu('perm-menu', 'Permissions');
  permMenu.id = 'permMenu';
  function renderPermission() {
    const mode = effectivePermission();
    const entry = PERMISSIONS.find((item) => item.id === mode);
    permBtn.dataset.mode = mode;
    permBtn.innerHTML = `${PERM_SVG[mode]}<span class="perm-chip-label">${entry.label}</span>`;
    const scope = modelOverride() ? 'this model only' : 'all models';
    permBtn.title = `Permissions: ${entry.label} (${scope}). ${entry.hint} Click to change.`;
    permBtn.setAttribute('aria-label', `Permissions: ${entry.label}. Change`);
    for (const row of permMenu.querySelectorAll('.model-option')) row.setAttribute('aria-selected', String(row.dataset.mode === mode));
  }
  function renderPermMenu() {
    const head = document.createElement('div');
    head.className = 'model-group-head';
    const title = document.createElement('span');
    title.textContent = 'Permissions';
    const scope = document.createElement('span');
    scope.className = 'model-group-quota';
    scope.textContent = modelOverride() ? 'This model only' : 'All models';
    head.append(title, scope);
    const rows = PERMISSIONS.map((entry) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'model-option perm-option';
      item.dataset.mode = entry.id;
      item.setAttribute('role', 'option');
      item.innerHTML = `<span class="model-option-icon">${PERM_SVG[entry.id]}</span><span class="model-option-text"><span class="model-option-label"></span><span class="model-option-hint"></span></span><svg class="model-option-check" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m3.5 8.5 3 3 6-7" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
      item.querySelector('.model-option-label').textContent = entry.label;
      item.querySelector('.model-option-hint').textContent = entry.hint;
      item.addEventListener('click', () => { choosePermission(entry.id); closePermMenu({ refocus: true }); });
      return item;
    });
    permMenu.replaceChildren(head, ...rows);
    renderPermission();
  }
  function choosePermission(mode) {
    if (!validPermission(mode)) return;
    if (modelOverride()) { modelPermissions = { ...modelPermissions, [activeModelId]: { permissionMode: mode } }; vscode.postMessage({ type: 'setModelSettings', id: activeModelId, permissionMode: mode }); }
    else { generalPermission = mode; vscode.postMessage({ type: 'setPermissionMode', mode }); }
    renderPermission();
  }
  function openPermMenu() {
    closeMentionMenu(); closeSlashMenu(); closeModelMenu(); closePlusMenu(); setIslandMenuOpen(scheduleMenu, false);
    renderPermMenu();
    const rect = barAnchor(permBtn).getBoundingClientRect();
    placeIslandMenu(permMenu, rect.left + rect.width / 2, Math.min(300, window.innerWidth - 20));
    setIslandMenuOpen(permMenu, true);
    permBtn.setAttribute('aria-expanded', 'true');
    (permMenu.querySelector('.model-option[aria-selected="true"]') || permMenu.querySelector('.model-option'))?.focus({ preventScroll: true });
  }
  function closePermMenu({ refocus = false } = {}) {
    if (!islandMenuOpen(permMenu)) return;
    setIslandMenuOpen(permMenu, false);
    permBtn.setAttribute('aria-expanded', 'false');
    if (refocus) permBtn.focus();
  }
  permBtn.addEventListener('click', () => (islandMenuOpen(permMenu) ? closePermMenu() : openPermMenu()));
  menuKeys(permMenu, closePermMenu);
  /** The host's state: the general mode and/or the per-model overrides; a missing part keeps what it was. */
  function receivePermission({ mode, models } = {}) {
    if (validPermission(mode)) generalPermission = mode;
    if (models && typeof models === 'object') modelPermissions = models;
    renderPermission();
  }
  renderPermission();
  vscode.postMessage({ type: 'requestPermission' });

  const savedModel = (() => { try { return vscode.getState()?.modelId; } catch { return null; } })();
  selectModel(optionFor(savedModel) ? savedModel : 'auto', { notifyExtension: Boolean(optionFor(savedModel)) && savedModel !== 'auto' });
  if (savedModel && !optionFor(savedModel)) pendingModelId = savedModel;

  // Ctrl+0 = Auto, Ctrl+1..9 = the picker's models in order.
  document.addEventListener('keydown', (event) => {
    if (!event.ctrlKey) return;
    const digit = /^Digit(\d)$/.exec(event.code)?.[1];
    const option = digit === undefined ? null : MODEL_OPTIONS[Number(digit)];
    if (!option) return;
    event.preventDefault();
    selectModel(option.id);
  });

  // The composer is one squircle at every width: the text spans the full width on top, the buttons run along the bottom
  // (the attach, model, agents and permission chips on the left; clock, dictate and the one send/stop slot on the right).
  // There is no pill state any more, so only the textarea's height follows what is typed.
  const composerEl = document.querySelector('.composer');
  const composerActions = composerEl.querySelector('.composer-actions');
  let savedDraft = null;
  function saveDraft(userInput = false, dropId) {
    if (!currentChatId) return;
    const text = editingQueue
      ? withSkillLines(formatQuotedPrompt(composerDraft?.quotes, composerDraft?.text || ''), composerDraft?.skills || [])
      : composedPromptText(promptInput.value);
    const files = (editingQueue ? composerDraft?.files || [] : attachments).filter(file => !file.pending).map((file) => file.path);
    const signature = JSON.stringify([currentChatId, text, files]);
    if (editingQueue) dropId = undefined;
    if (signature === savedDraft && !userInput && !dropId) return;
    savedDraft = signature;
    vscode.postMessage({ type: 'saveDraft', chatId: currentChatId, text, attachments: files, ...(dropId ? { dropId } : {}), ...(userInput && text.length ? { userInput: true } : {}) });
  }
  // While dictation runs under existing text, the composer reserves one extra "live row" below it (two lines of the future text)
  // for the meter and then the ghost lines; the written text above stays on screen. See openVoiceRow.
  const VOICE_ROW = 40; // px, matches --voice-row in style.css
  let voiceRowOpen = false;
  function syncComposerShape() {
    if (!promptInput.value) { promptInput.style.height = ''; return; }
    promptInput.style.height = 'auto';
    promptInput.style.height = `${Math.min(promptInput.scrollHeight, 140 + (voiceRowOpen ? VOICE_ROW : 0))}px`;
  }
  function autoGrow(event) {
    if (event?.type === 'input') vscode.postMessage({ type: 'composerActivity' });
    saveDraft(event?.type === 'input' && !editingQueue, event?.detail?.dropId);
    syncComposerShape();
  }
  promptInput.addEventListener('input', autoGrow);
  // A width change re-wraps the text and can crowd the bar. The composer also changes height on every wrapped line and every animation
  // frame of its growth; neither re-wraps anything, so only a new width runs the two measurements (each one forces a layout).
  let composerWidth = -1;
  const onComposerResize = (entries) => {
    const width = entries[entries.length - 1].contentRect.width;
    if (width === composerWidth) return;
    composerWidth = width;
    syncComposerShape();
    fitComposerBar();
  };

  // ---------- The bar is a taskbar: + | left pins ... right pins | send ----------
  // + and send are fixed at the ends. Like a desktop taskbar the pinned items (composer controls, + menu actions and skills)
  // gather at two ends: `pins` run rightwards from +, `pinsRight` sit against send (dictate by default). Each end is its own
  // strip; dragging an item across the gap moves it to the other end. The pins live in the host (shared by every window, kept
  // across sessions); a page without a host shows the controls the bar always had. Items move between the strips in the DOM;
  // their listeners travel with them. An unpinned control still works from the + menu, and shows at the end of the left strip
  // while it is live (recording, polishing, scheduled).
  const composerBar = composerEl.querySelector('.composer-bar');
  const composerTools = composerEl.querySelector('.composer-tools:not(.composer-tools-end)');
  const composerToolsEnd = composerEl.querySelector('.composer-tools-end');
  const STRIPS = [composerTools, composerToolsEnd];
  const agentsChip = document.getElementById('agentsBtn');
  const LEGACY_LAYOUT = { pins: ['model', 'agents', 'perm'], pinsRight: ['schedule', 'polish', 'mic'] };
  const normalizeLayout = (raw) => {
    const list = (value) => (Array.isArray(value) ? [...new Set(value.filter((id) => typeof id === 'string' && id))] : null);
    const pinsRight = list(raw?.pinsRight) ?? (raw ? [] : LEGACY_LAYOUT.pinsRight.slice());
    return { pins: (list(raw?.pins) ?? LEGACY_LAYOUT.pins.slice()).filter((id) => !pinsRight.includes(id)), pinsRight, showSkillNames: raw?.showSkillNames !== false };
  };
  let composerLayout = normalizeLayout(window.COMPOSER_LAYOUT);
  const BAR_CONTROLS = { model: modelPickerBtn, agents: agentsChip, perm: permBtn, plan: planBtn, schedule: scheduleBtn, polish: polishBtn, mic: micBtn };
  const isPinned = (id) => composerLayout.pins.includes(id) || composerLayout.pinsRight.includes(id);
  const svgOf = (el) => el?.querySelector('svg')?.outerHTML || '';
  // A menu that belongs to a control opens over it; with the control unpinned or scrolled away, over the + button.
  function barAnchor(el) {
    if (!el?.offsetParent) return attachBtn;
    const strip = el.parentElement.getBoundingClientRect(), box = el.getBoundingClientRect();
    return box.right <= strip.left + 4 || box.left >= strip.right - 4 ? attachBtn : el;
  }
  function composerControls() {
    const permEntry = PERMISSIONS.find((entry) => entry.id === effectivePermission());
    const agentCount = agentsChip.hidden ? 0 : Number(agentsChip.querySelector('.agents-chip-count')?.textContent) || 0;
    return [
      { id: 'model', label: 'Model', sub: () => optionFor(activeModelId)?.label || '', icon: () => modelPickerBtn.querySelector('.model-picker-icon').innerHTML, run: openModelMenu },
      { id: 'perm', label: 'Permissions', sub: () => permEntry?.label || '', icon: () => PERM_SVG[effectivePermission()], run: openPermMenu },
      { id: 'plan', label: 'Plan mode', sub: () => (planMode ? 'On · Alt+Shift+P' : 'Alt+Shift+P'), icon: () => svgOf(planBtn), run: () => { setPlanMode(!planMode); promptInput.focus(); } },
      { id: 'schedule', label: 'Schedule send', sub: () => (scheduleArmed ? scheduleTimer.describe() || 'On' : ''), icon: () => svgOf(scheduleBtn), run: () => scheduleBtn.click(), title: () => scheduleTitle },
      { id: 'polish', label: 'Format with LLM', sub: () => (polishing ? 'Formatting…' : ''), icon: () => svgOf(polishBtn), run: () => { if (polishing) return; if (!promptInput.value.trim()) { promptInput.focus(); showToast('Type a prompt first.'); return; } polishBtn.click(); }, title: () => polishBtn.title },
      { id: 'mic', label: 'Dictate', sub: () => (micBtn.classList.contains('recording') ? 'Recording' : ''), icon: () => svgOf(micBtn), run: () => micBtn.click(), disabled: () => micBtn.disabled },
      { id: 'agents', label: 'Agents', sub: () => (agentCount ? String(agentCount) : 'None running'), icon: () => svgOf(agentsChip), run: () => agentsChip.click() },
    ];
  }
  function pinButton(id) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'composer-icon-btn composer-pin';
    btn.dataset.pin = id;
    if (id.startsWith('skill:')) {
      const name = id.slice(6);
      btn.classList.add('composer-skill');
      btn.dataset.kind = 'skill';
      const label = document.createElement('span');
      label.className = 'composer-skill-name';
      label.textContent = name;
      btn.append(skillMark(name), label);
      btn.addEventListener('click', () => {
        if (selectedSkills.includes(name)) selectedSkills = selectedSkills.filter((skill) => skill !== name);
        else selectedSkills.push(name);
        renderAttachments();
        renderComposerState();
        promptInput.focus();
      });
      return btn;
    }
    const action = PLUS_ACTIONS.find((item) => item.id === id);
    if (!action) return null;
    const kind = pinKind(id);
    if (kind) { btn.dataset.kind = kind; btn.append(kindTile(kind, action.icon)); } else btn.innerHTML = action.icon;
    btn.title = action.label.replace(/…$/, '');
    btn.setAttribute('aria-label', btn.title);
    btn.addEventListener('click', action.run);
    return btn;
  }
  /** Pinned skills show whether they are attached to this draft, and refresh their icon when the catalogue arrives. */
  function syncSkillPins() {
    for (const btn of document.querySelectorAll('.composer-skill')) {
      const name = btn.dataset.pin.slice(6);
      const on = selectedSkills.includes(name);
      btn.setAttribute('aria-pressed', String(on));
      btn.title = on ? `Skill · ${name} (attached; click to remove)` : `Skill · ${name} · click to attach`;
      btn.setAttribute('aria-label', btn.title);
    }
  }
  // Every item has one place in the DOM: its strip, in pin order; unpinned controls wait at the end of the left strip.
  const pinElement = (id) => BAR_CONTROLS[id] || [...composerBar.querySelectorAll('.composer-pin')].find((el) => el.dataset.pin === id);
  // Once the skill catalogue is loaded, deleted or unknown skill pins stay off the bar instead of leaving ghost monograms.
  const isAvailablePin = (id) => !id.startsWith('skill:') || !plusCatalogLoaded || plusCatalog.skills.some((skill) => skill.name === id.slice(6));
  function applyComposerLayout() {
    const { pins, pinsRight } = composerLayout;
    const all = [...pins, ...pinsRight];
    for (const el of composerBar.querySelectorAll('.composer-pin')) if (!all.includes(el.dataset.pin) || !isAvailablePin(el.dataset.pin)) el.remove();
    const put = (strip, id) => {
      if (!isAvailablePin(id)) return;
      let el = pinElement(id);
      if (el?.classList.contains('composer-skill')) el.querySelector('.skill-mark').replaceWith(skillMark(id.slice(6)));
      el ||= pinButton(id);
      if (!el) return;
      el.dataset.pin = id;
      el.classList.toggle('is-unpinned', !all.includes(id));
      if (el.parentElement !== strip || el !== strip.lastElementChild) strip.append(el); // keeps focus when nothing moves
    };
    for (const id of pins) put(composerTools, id);
    for (const id of Object.keys(BAR_CONTROLS)) if (!all.includes(id)) put(composerTools, id);
    for (const id of pinsRight) put(composerToolsEnd, id);
    composerEl.classList.toggle('show-skill-names', composerLayout.showSkillNames);
    composerEl.classList.toggle('has-end-pins', pinsRight.some(isAvailablePin));
    syncSkillPins();
    for (const pin of plusMenu.querySelectorAll('.plus-pin')) pin.syncPin?.();
    fitComposerBar();
  }
  function saveComposerLayout() {
    vscode.postMessage({ type: 'setComposerLayout', layout: composerLayout });
  }
  function setPinned(id, on) {
    if (on === isPinned(id)) return;
    const drop = (list) => list.filter((pin) => pin !== id);
    composerLayout = { ...composerLayout, pins: on ? [...composerLayout.pins, id] : drop(composerLayout.pins), pinsRight: drop(composerLayout.pinsRight) };
    applyComposerLayout();
    if (on) requestAnimationFrame(() => { composerTools.scrollTo({ left: composerTools.scrollWidth, behavior: REDUCED_MOTION.matches ? 'auto' : 'smooth' }); });
    saveComposerLayout();
  }
  function receiveComposerLayout(raw) {
    const next = normalizeLayout(raw);
    if (reorder) return; // a drag in flight owns the order; it saves its own when it lands
    if (JSON.stringify(next) === JSON.stringify(composerLayout)) return;
    composerLayout = next;
    applyComposerLayout();
    if (plusMenuOpen()) { renderPlusMenu(); placePlusMenu(); }
  }

  // Reordering: drag a pinned item along a strip or across the gap to the other end (its neighbours glide aside), or Alt+←/→
  // on a focused one; past the last item of the left end, Alt+→ moves it to the right end, and back.
  // The order is one sequence with the gap in it: [...left, GAP, ...right].
  const GAP = '|';
  const shownIn = (strip) => [...strip.children].filter((el) => el.dataset.pin && el.offsetParent && isPinned(el.dataset.pin));
  const shownSequence = () => [...shownIn(composerTools).map((el) => el.dataset.pin), GAP, ...shownIn(composerToolsEnd).map((el) => el.dataset.pin)];
  /** A new sequence for the items on screen; pins that are not showing (no agents running) keep their end and slot. */
  function reorderShown(sequence) {
    const shown = new Set(sequence);
    const queue = [...sequence];
    const before = new Map([...shownIn(composerTools), ...shownIn(composerToolsEnd)].map((el) => [el, el.getBoundingClientRect().left]));
    const next = [...composerLayout.pins, GAP, ...composerLayout.pinsRight].map((id) => (shown.has(id) ? queue.shift() : id));
    const gap = next.indexOf(GAP);
    composerLayout = { ...composerLayout, pins: next.slice(0, gap), pinsRight: next.slice(gap + 1) };
    const focused = document.activeElement;
    applyComposerLayout();
    if (focused?.isConnected && focused !== document.activeElement) focused.focus({ preventScroll: true });
    if (REDUCED_MOTION.matches) return;
    for (const [el, left] of before) {
      const dx = left - el.getBoundingClientRect().left;
      if (Math.abs(dx) > 0.5 && !el.classList.contains('is-dragging')) el.animate([{ translate: `${dx}px 0` }, { translate: '0 0' }], { duration: 220, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
    }
  }
  let reorder = null;
  let swallowClickUntil = 0;
  for (const strip of STRIPS) {
    strip.addEventListener('pointerdown', (event) => {
      const item = event.button === 0 && event.target.closest('[data-pin]');
      if (!item || !isPinned(item.dataset.pin)) return;
      reorder = { item, id: item.dataset.pin, x: event.clientX, pointerId: event.pointerId, moved: false };
    });
    strip.addEventListener('click', (event) => {
      if (performance.now() < swallowClickUntil) { event.stopImmediatePropagation(); event.preventDefault(); swallowClickUntil = 0; }
    }, true);
  }
  window.addEventListener('pointermove', (event) => {
    if (!reorder || event.pointerId !== reorder.pointerId) return;
    if (!reorder.moved) {
      if (Math.abs(event.clientX - reorder.x) < 6) return;
      reorder.moved = true;
      reorder.item.classList.add('is-dragging');
      composerBar.classList.add('is-reordering'); // the right end opens a drop slot even when it is empty
      try { reorder.item.setPointerCapture(event.pointerId); } catch {}
    }
    // Which end: the right one once the pointer reaches its strip (or the slot it opens while empty).
    const toRight = event.clientX >= composerToolsEnd.getBoundingClientRect().left - 6;
    const strip = toRight ? composerToolsEnd : composerTools;
    const box = strip.getBoundingClientRect();
    if (event.clientX < box.left + 24) strip.scrollLeft -= 8;
    else if (event.clientX > box.right - 24) strip.scrollLeft += 8;
    const others = shownIn(strip).filter((el) => el !== reorder.item);
    let index = others.findIndex((el) => { const r = el.getBoundingClientRect(); return event.clientX < r.left + r.width / 2; });
    if (index < 0) index = others.length;
    const ids = others.map((el) => el.dataset.pin);
    ids.splice(index, 0, reorder.id);
    const rest = (other) => shownIn(other).map((el) => el.dataset.pin).filter((id) => id !== reorder.id);
    const sequence = toRight ? [...rest(composerTools), GAP, ...ids] : [...ids, GAP, ...rest(composerToolsEnd)];
    if (sequence.join('\n') !== shownSequence().join('\n')) reorderShown(sequence);
  });
  const endReorder = (event) => {
    if (!reorder || event.pointerId !== reorder.pointerId) return;
    const { item, moved } = reorder;
    reorder = null;
    if (!moved) return;
    item.classList.remove('is-dragging');
    composerBar.classList.remove('is-reordering');
    swallowClickUntil = performance.now() + 400; // the release is not a click on the item
    fitComposerBar();
    saveComposerLayout();
  };
  window.addEventListener('pointerup', endReorder);
  window.addEventListener('pointercancel', endReorder);
  composerBar.addEventListener('keydown', (event) => {
    const item = event.target.closest?.('[data-pin]');
    if (!event.altKey || !item || !isPinned(item.dataset.pin) || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
    event.preventDefault();
    const sequence = shownSequence();
    const from = sequence.indexOf(item.dataset.pin);
    const to = Math.max(0, Math.min(sequence.length - 1, from + (event.key === 'ArrowLeft' ? -1 : 1)));
    if (from === to) return;
    sequence.splice(to, 0, ...sequence.splice(from, 1));
    reorderShown(sequence);
    item.focus();
    saveComposerLayout();
  });
  // A mouse wheel scrolls a strip sideways; a focused item scrolls itself into view.
  for (const strip of STRIPS) {
    strip.addEventListener('wheel', (event) => {
      if (strip.scrollWidth <= strip.clientWidth + 1 || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      event.preventDefault();
      strip.scrollLeft += event.deltaY;
    }, { passive: false });
    strip.addEventListener('focusin', (event) => { // only the strip scrolls, never the transcript around it
      const item = event.target.getBoundingClientRect(), box = strip.getBoundingClientRect();
      if (item.left < box.left) strip.scrollLeft -= box.left - item.left + 4;
      else if (item.right > box.right) strip.scrollLeft += item.right - box.right + 4;
    });
    strip.addEventListener('scroll', syncStripFades, { passive: true });
  }
  // Items fade under a strip's edges, and only on a side where more of them are waiting.
  function syncStripFades() {
    for (const strip of STRIPS) {
      const max = strip.scrollWidth - strip.clientWidth;
      strip.classList.toggle('fade-start', max > 1 && strip.scrollLeft > 1);
      strip.classList.toggle('fade-end', max > 1 && strip.scrollLeft < max - 1);
    }
  }

  // Before the strip scrolls it sheds secondary text in steps (permission text, redundant model family prefix, clock time,
  // then tighter buttons); the selected model's own name stays visible and the strip scrolls when crowded. Measured from layout
  // geometry (offsetLeft/offsetWidth), never scrollWidth or getBoundingClientRect.
  const FIT_STEPS = ['fit-perm', 'fit-model', 'fit-time', 'fit-tight'];
  const STRIP_PAD = 3; // style.css: the strip's inset that keeps hover growth and focus rings inside its clip
  const overflows = (strip) => {
    const end = Math.max(0, ...[...strip.children].filter((item) => item.offsetParent).map((item) => item.offsetLeft + item.offsetWidth));
    return end > strip.clientWidth - STRIP_PAD + 1;
  };
  const tight = () => STRIPS.some(overflows);
  function fitComposerBar() {
    composerEl.classList.remove(...FIT_STEPS, 'strip-collapsed');
    for (const step of FIT_STEPS) { if (!tight()) break; composerEl.classList.add(step); }
    // Only + and send fit: both ends fold away (everything is still in the + menu).
    composerEl.classList.toggle('strip-collapsed', composerBar.clientWidth - attachBtn.offsetWidth - composerActions.offsetWidth < 44);
    syncStripFades();
    fitWatch?.takeRecords(); // our own class changes are not news
  }
  if (typeof ResizeObserver === 'function') new ResizeObserver(onComposerResize).observe(composerEl);
  // The bar's content and any class on the bar or the composer (is-voice hides the polish button, has-time widens the clock) can change its width.
  let fitWatch = null;
  if (typeof MutationObserver === 'function') {
    fitWatch = new MutationObserver(fitComposerBar);
    fitWatch.observe(composerBar, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'class'] });
    fitWatch.observe(composerEl, { attributes: true, attributeFilter: ['class'] });
  }
  document.fonts?.ready.then(fitComposerBar);
  applyComposerLayout();

  // ---------- P17-F: Stop, in-session turn queue, Steer Now ----------
  // Idle: send arrow. Busy + empty composer: the arrow gives way to a crimson
  // Stop: only this button stops a turn, never a key. Busy + text: Stop plus a Queue button; Enter queues the turn,
  // Ctrl+Enter steers (interrupts and sends now). Queued turns dispatch FIFO
  // in the extension even when this chat isn't visible. Pause holds the next turn; Stop also interrupts the current one.
  const SEND_SVG = sendBtn.innerHTML;
  const SAVE_EDIT_SVG = '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m3 8 3.25 3.25L13 4.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const QUEUE_SVG = '<svg viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="M6.5 13V4.5M3 8l3.5-3.5L10 8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/><path d="M12.5 9.5v4M10.5 11.5h4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
  const STOP_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="4.25" y="4.25" width="7.5" height="7.5" rx="1.75" fill="currentColor"/></svg>';
  const stopBtn = document.createElement('button');
  stopBtn.type = 'button'; stopBtn.id = 'stopBtn'; stopBtn.className = 'composer-icon-btn stop-btn'; stopBtn.title = 'Stop'; stopBtn.hidden = true;
  stopBtn.setAttribute('aria-label', 'Stop the running turn');
  stopBtn.innerHTML = STOP_SVG;
  composerActions.insertBefore(stopBtn, sendBtn);

  let busy = false;
  let isCompacting = false;
  let activeCompactDivider = null;
  let queuePaused = false;
  let awaitingInterruptAck = false; // the host's turn_complete for a turn this window already closed out
  let turnQueue = []; // { id, text, modelId, attachments }
  let pendingRevertSendFirst = false; // one-shot: after reverting with a paused carried queue, Enter sends the edited prompt first
  let queueOrder = []; // the strip's one list, as the user dragged it: "turn:<id>" / "scheduled:<id>" keys
  let pendingQueueOrder = null; // keep the drop visible through intermediate host snapshots
  const pendingQueueEdits = new Map();
  function receiveQueueTurns(turns, chatId) {
    const result = (turns || []).slice();
    for (const [key, pending] of pendingQueueEdits) {
      if (pending.chatId !== chatId) continue;
      const at = result.findIndex(turn => turn.id === pending.turn.id);
      if (at >= 0 && result[at].clientEditId === pending.turn.clientEditId) pendingQueueEdits.delete(key);
      else if (at >= 0) result[at] = { ...result[at], ...pending.turn, editing: pending.editing };
      else result.push({ ...pending.turn, queued: true, editing: pending.editing });
    }
    return result;
  }
  function receiveQueueOrder(order) {
    const received = Array.isArray(order) ? order : [];
    if (pendingQueueOrder?.chatId !== currentChatId) pendingQueueOrder = null;
    if (pendingQueueOrder && received.join() !== pendingQueueOrder.order.join()) queueOrder = pendingQueueOrder.order;
    else { queueOrder = received; pendingQueueOrder = null; }
  }
  let composerDraft = null;
  /** Deletes the queued or scheduled prompt being edited and closes the edit. */
  function dropQueueEdit() {
    const { taskId, chatId, turn } = editingQueue;
    queueAction(taskId ? 'cancelScheduledTask' : 'removeQueuedTurn', { chatId, taskId, id: turn.id });
    if (!taskId) { const at = turnQueue.findIndex(item => item.id === turn.id); if (at >= 0) turnQueue.splice(at, 1); }
    editingQueue = null;
  }
  let namedDraft = null;
  function draftQueueTitle(fullText, existing) {
    if (namedDraft?.composerText === composedPromptText() && namedDraft.chatId === currentChatId) return namedDraft.title;
    return existing?.text === fullText ? existing.promptTitle : undefined;
  }

  function saveQueueEdit(finish = false, { submit = false, dropId } = {}) {
    if (!editingQueue) return;
    if (dropId) (editingQueue.dropIds ||= []).push(dropId);
    if (attachments.some(file => file.pending)) return;
    const fullText = composedPromptText(promptInput.value);
    // Everything removed (text, quotes, files and pictures) and the edit is being closed: the prompt is gone, not saved empty.
    if (finish && !promptInput.value.trim() && !attachments.length && !replyQuotes.length && !selectedSkills.length) {
      dropQueueEdit();
      return;
    }
    const turn = { ...editingQueue.turn, text: fullText, promptTitle: draftQueueTitle(fullText, editingQueue.turn), modelId: pendingModelId || activeModelId, attachments: attachments.map(file => file.path), files: attachments.slice() };
    if (!editingQueue.taskId) {
      const original = turnQueue.find(item => item.id === turn.id);
      if (original) Object.assign(original, turn);
    }
    const clearReset = Boolean(finish && editingQueue.wasQuotaReset && (editingQueue.chooseModel || editingQueue.modelTouched) && !scheduleArmed);
    let nextSchedule = null;
    if (finish && editingQueue.taskId && editingQueue.scheduleTouched && scheduleArmed) {
      const at = scheduleTimer.resolve();
      nextSchedule = at
        ? { dispatchTrigger: 'fixed-time', dispatchTime: new Date(at).toISOString() }
        : { dispatchTrigger: 'quota-reset', resetWindow: scheduleTimer.resetWindow, ...(turn.modelId === 'auto' ? { resetAgent: scheduleModel() } : {}) };
      if (submit && scheduleTimer.mode) {
        scheduleTimer.setPreferred(scheduleTimer.mode);
        vscode.postMessage({ type: 'scheduleMode', mode: scheduleTimer.mode });
      }
    }
    queueAction(editingQueue.taskId ? 'saveScheduledDraft' : 'editQueuedTurn', {
      chatId: editingQueue.chatId,
      taskId: editingQueue.taskId,
      turn,
      editing: !finish,
      ...(editingQueue.dropIds?.length ? { dropIds: editingQueue.dropIds.slice() } : {}),
      ...(clearReset ? { clearReset: true } : {}),
      ...(nextSchedule ? { schedule: nextSchedule } : {}),
    });
    if (finish) editingQueue = null;
  }
  function editQueuePrompt(turn, taskId = null, { chooseModel = false, schedule = null } = {}) {
    if (!editingQueue) composerDraft = { text: promptInput.value, files: attachments.slice(), skills: selectedSkills.slice(), quotes: replyQuotes.slice(), modelId: pendingModelId || activeModelId };
    saveQueueEdit(true);
    const taskSchedule = schedule || (taskId && schedulerTasks.find(item => item.id === taskId));
    const wasQuotaReset = Boolean(taskSchedule?.dispatchTrigger === 'quota-reset');
    const notBefore = Number.isFinite(Date.parse(taskSchedule?.notBefore || '')) ? Date.parse(taskSchedule.notBefore) : 0;
    editingQueue = { turn, taskId, chatId: currentChatId, wasQuotaReset, notBefore, chooseModel, modelTouched: false, scheduleTouched: false };
    const extracted = extractLeadingQuotes(turn.text || '');
    promptInput.value = extracted.body;
    selectedSkills = extracted.skills;
    replyQuotes = extracted.quotes;
    attachments = (turn.files || []).slice();
    const hadSchedule = Boolean(taskId && taskSchedule && scheduleTimer.load(taskSchedule));
    scheduleChoice = hadSchedule ? true : (taskId ? false : null);
    selectModel(turn.modelId || 'auto');
    if (pendingModelId) refreshScheduleDefault();
    if (!taskId) queueAction('editQueuedTurn', { turn, editing: true });
    renderReplyQuotes({ syncEdit: false }); renderAttachments(); autoGrow(); renderComposerState(); renderTurnQueue(); promptInput.focus();
  }
  function finishQueueEdit({ schedule = false, submit = false } = {}) {
    const fullText = composedPromptText(promptInput.value.trim());
    const editTaskId = editingQueue?.taskId || '';
    if (schedule && editingQueue && !editTaskId && fullText) {
      schedulePrompt(fullText, editingQueue);
      editingQueue = null;
    } else if (submit && editTaskId && editingQueue.scheduleTouched && !scheduleArmed && fullText) {
      flushVoiceDraft();
      const turn = { id: crypto.randomUUID(), text: fullText, promptTitle: draftQueueTitle(fullText, editingQueue?.turn), modelId: pendingModelId || activeModelId, attachments: attachments.map(file => file.path), files: attachments.slice(), verify: autoVerify, pipeline: false };
      queueAction('cancelScheduledTask', { taskId: editTaskId });
      editingQueue = null;
      if (busy || turnQueue.length || hasScheduledPending(editTaskId)) { turnQueue.push(turn); queueAction('queueTurn', { turn }); }
      else steerTurn(turn);
    } else saveQueueEdit(true, { submit });
    const draft = composerDraft;
    composerDraft = null;
    scheduleChoice = null;
    scheduleTimer.clear();
    promptInput.value = draft?.text || '';
    attachments = draft?.files || [];
    selectedSkills = draft?.skills?.slice() || [];
    replyQuotes = draft?.quotes ? draft.quotes.slice() : [];
    if (draft?.modelId) selectModel(draft.modelId); else refreshScheduleDefault();
    renderReplyQuotes({ syncEdit: false }); renderAttachments(); autoGrow(); renderComposerState(); renderTurnQueue();
  }

  function renderComposerState() {
    const unscheduling = Boolean(editingQueue?.taskId && editingQueue.scheduleTouched && !scheduleArmed);
    const otherScheduled = hasScheduledPending(unscheduling ? editingQueue?.taskId : '');
    const held = busy || turnQueue.length > 0 || otherScheduled;
    const hasText = Boolean(promptInput.value.trim() || selectedSkills.length);
    const queueing = (!editingQueue && held && !scheduleArmed && hasText)
      || (unscheduling && held);
    // Dictation owns the composer until it ends (the microphone again, or Esc): sending now would send a half-finished draft.
    // Only the window the text lands in shows dictation (the host tells every other window `idle`), so it alone is locked.
    const dictating = composerEl.classList.contains('is-voice');
    // The bottom-right slot holds exactly one of the two, so the bar never reshuffles under the pointer: send whenever there is
    // something to send (or an edit to save), stop only while a turn runs and there is nothing typed.
    const sending = Boolean(editingQueue) || !busy || hasText || unscheduling;
    stopBtn.hidden = sending;
    sendBtn.hidden = !sending;
    sendBtn.disabled = dictating || (unscheduling && !hasText);
    const mode = unscheduling ? (queueing ? 'queue' : 'send') : editingQueue ? 'edit' : queueing ? 'queue' : 'send';
    if (sendBtn.dataset.mode !== mode) {
      sendBtn.dataset.mode = mode;
      sendBtn.classList.toggle('is-queue', queueing);
      sendBtn.innerHTML = mode === 'edit' ? SAVE_EDIT_SVG : queueing ? QUEUE_SVG : SEND_SVG;
    }
    sendBtn.title = dictating ? 'Finish dictating first: click the microphone to stop, or press Esc to cancel'
      : unscheduling
      ? (queueing ? 'Remove schedule and queue behind pending prompts (Enter). Ctrl+Enter sends now.' : 'Remove schedule and send now (Enter)')
      : queueing ? (queuePaused ? 'Add to the paused queue (Enter). Ctrl+Enter sends now.' : (!busy && !turnQueue.length && otherScheduled ? 'Queue behind scheduled prompts (Enter). Ctrl+Enter sends now.' : 'Queue for after this turn (Enter). Ctrl+Enter sends now.'))
      : editingQueue ? (promptInput.value.trim() || attachments.length || replyQuotes.length || selectedSkills.length ? 'Save queue edits (Enter). Ctrl+Enter sends now.' : 'Nothing left: delete this queued prompt (Enter)') : 'Send';
    polishBtn.disabled = micWrap.classList.contains('is-polishing') || !promptInput.value.trim();
    syncSkillPins();
    autoGrow(); // Stop/Queue buttons change the text column's width, so re-measure
  }
  function setBusy(next) {
    const changed = busy !== next;
    busy = next;
    document.body.classList.toggle('is-turn-busy', next);
    if (!next) railWorking = null;
    renderComposerState(); syncPending(); renderProjectList();
    if (changed) renderTurnQueue();
  }

  // One status follows the active turn, including work hidden inside folded steps.
  const pendingEl = document.createElement('div');
  pendingEl.className = 'msg-pending';
  pendingEl.setAttribute('role', 'status');
  pendingEl.innerHTML = '<span class="pending-orb" aria-hidden="true"></span><span class="pending-tool-icon" aria-hidden="true" hidden></span><span class="pending-label">Thinking</span><span class="pending-detail" role="status"></span><span class="pending-time" aria-hidden="true"></span><span class="pending-tokens"></span><span class="pending-progress" role="progressbar" aria-label="Getting ready" hidden><i></i></span>';
  const pendingToolIcon = pendingEl.querySelector('.pending-tool-icon');
  const pendingLabel = pendingEl.querySelector('.pending-label');
  const pendingDetail = pendingEl.querySelector('.pending-detail');
  const pendingTime = pendingEl.querySelector('.pending-time');
  const pendingTokens = pendingEl.querySelector('.pending-tokens');
  const pendingProgress = pendingEl.querySelector('.pending-progress');
  const startWaits = { turn: {}, scheduler: {} };
  const startWait = () => startWaits.turn.state || startWaits.scheduler.state;
  // Monetary comparisons live in Settings, including the current chat's estimate.
  function renderChatCost(usd) {
    chatSettings.chatCost(usd);
  }
  // Show the oldest active tool once it has been running for two seconds, so quick tool calls don't flash.
  function renderPendingClock() {
    const now = Date.now();
    const preparing = startWait();
    const host = !preparing && pendingEl.isConnected && !liveThought ? turnHost() : null;
    let activeTool = null;
    for (const card of document.querySelectorAll('.tool-card.is-running[data-started-at]')) {
      const elapsed = now - Number(card.dataset.startedAt);
      const text = elapsed >= 1000 ? formatDuration(elapsed) : '';
      const time = card.querySelector('.tool-time');
      if (time && time.textContent !== text) time.textContent = text;
      if (host?.contains(card) && (elapsed >= 2000 || card.hasAttribute('data-wait-start'))
          && (!activeTool || Number(card.dataset.startedAt) < Number(activeTool.dataset.startedAt))) activeTool = card;
    }
    const wait = activeTool?.hasAttribute('data-wait-start') ? activeTool : null;
    const tool = activeTool && !wait ? toolInfo.get(activeTool) : null;
    const kind = tool?.kind || '';
    pendingEl.classList.toggle('is-waiting', Boolean(preparing));
    pendingEl.classList.toggle('is-timer', Boolean(wait));
    pendingEl.classList.toggle('is-tool', Boolean(tool));
    if (pendingToolIcon.dataset.kind !== kind) {
      pendingToolIcon.dataset.kind = kind;
      pendingToolIcon.innerHTML = kind ? TOOL_ICONS[kind] || TOOL_ICONS.other : '';
      pendingToolIcon.hidden = !kind;
    }
    if (preparing) {
      if (pendingEl.dataset.stage !== preparing.stage) pendingEl.dataset.stage = preparing.stage;
      const tip = preparing.source === 'scheduler' ? 'Clanker sends scheduled prompts once their checks pass.'
        : (turnQueue.length || busy) ? 'Your queued prompts send as soon as this finishes.' : 'Your prompt sends as soon as this finishes.';
      if (pendingEl.title !== tip) pendingEl.title = tip;
    } else {
      if (pendingEl.dataset.stage !== undefined) delete pendingEl.dataset.stage;
      if (pendingEl.title) pendingEl.title = '';
    }
    const label = preparing ? 'Getting ready' : wait ? 'Timer'
      : kind === 'shell' ? 'Running command' : tool ? `Running tool · ${toolDisplayName(tool.name, kind)}` : 'Thinking';
    if (pendingLabel.textContent !== label) pendingLabel.textContent = label;
    const pct = preparing && preparing.progress !== null ? Math.round(preparing.progress * 100) : null;
    const detail = preparing ? [preparing.label, pct !== null ? `${pct}%` : ''].filter(Boolean).join(' ')
      : tool ? (activeTool.querySelector('.tool-label')?.textContent || tool.command).trim() : '';
    if (pendingDetail.textContent !== detail) pendingDetail.textContent = detail;
    const detailTitle = tool ? tool.command : '';
    if (pendingDetail.title !== detailTitle) pendingDetail.title = detailTitle;
    const hasProgress = pct !== null;
    if (pendingProgress.hidden !== !hasProgress) pendingProgress.hidden = !hasProgress;
    if (hasProgress) {
      const pctStr = String(pct);
      if (pendingProgress.getAttribute('aria-valuenow') !== pctStr) {
        pendingProgress.style.setProperty('--p', pctStr);
        pendingProgress.setAttribute('aria-valuenow', pctStr);
      }
    } else if (pendingProgress.hasAttribute('aria-valuenow')) {
      pendingProgress.removeAttribute('aria-valuenow');
    }
    let ms = preparing ? Math.max(0, now - preparing.since) : turnStartedAt ? now - turnStartedAt : 0;
    if (wait) {
      ms = now - Number(wait.dataset.waitStart);
      const total = Number(wait.dataset.waitSecs) * 1000;
      if (total > ms) ms = total - ms;
    } else if (tool) {
      ms = now - Number(activeTool.dataset.startedAt);
    }
    if (liveThought) { const t = now - liveThought.startedAt >= 1000 ? formatDuration(now - liveThought.startedAt) : ''; if (liveThought.time.textContent !== t) liveThought.time.textContent = t; }
    const clock = (preparing || activeTool || turnStartedAt) && ms >= 1000 ? formatDuration(ms) : '';
    if (pendingTime.textContent !== clock) pendingTime.textContent = clock; // the pill sits inside the observed transcript: only a real change may mutate it
  }
  let pendingClockTick = 0;
  function syncPendingClockTick() {
    const active = Boolean(busy || startWait() || liveThought || pendingEl.isConnected)
      && !document.hidden && !document.documentElement.hasAttribute('data-webview-hidden');
    if (active && !pendingClockTick) pendingClockTick = setInterval(renderPendingClock, 1000);
    else if (!active && pendingClockTick) { clearInterval(pendingClockTick); pendingClockTick = 0; }
  }
  document.addEventListener('clanker-webview-visibility', () => {
    if (!document.hidden && !document.documentElement.hasAttribute('data-webview-hidden') && (busy || startWait() || liveThought || pendingEl.isConnected)) renderPendingClock();
    syncPendingClockTick();
  });

  // Live reasoning. It stays open while the model thinks and while its tools run, so you can read what it is working out
  // and steer it. When the next thought arrives, the previous thought collapses to one line and the completed tool calls
  // between them bundle into a collapsed "N steps" row. When reply text arrives or the turn ends, all thoughts and their
  // tool groups fold together into one summary above the answer.
  const THOUGHT_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M12 5.5a3 3 0 0 0-6-.2A3.5 3.5 0 0 0 3.6 11a4.2 4.2 0 0 0 1.9 7.4 3.7 3.7 0 0 0 6.5 1.4 3.7 3.7 0 0 0 6.5-1.4 4.2 4.2 0 0 0 1.9-7.4A3.5 3.5 0 0 0 18 5.3a3 3 0 0 0-6 .2v14.3"/>
    <path d="M6 5.3c0 1.4.8 2.4 2 2.9m10-2.9c0 1.4-.8 2.4-2 2.9M5.5 18.4c-.2-1.6.7-3 2-3.6m11 3.6c.2-1.6-.7-3-2-3.6"/>
  </svg>`;
  let liveThought = null; // { fold, body, preview, time, text, startedAt, pinned }
  let openThought = null; // last shown thought, kept open across tool steps until the next thought, reply text, or turn end
  let openTodo = null; // latest update_steps card in the active turn; only superseded by a newer update_steps or manual collapse
  const thoughtPreview = (text) => {
    const flat = String(text || '')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/(^|\n)\s{0,3}(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)/g, '$1')
      .replace(/(\*\*|__|~~)(?=\S)([\s\S]*?\S)\1/g, '$2')
      .replace(/(^|[^*\w])\*(?=\S)([^*]*?\S)\*(?![*\w])/g, '$1$2')
      .replace(/(^|[^_\w])_(?=\S)([^_]*?\S)_(?![_\w])/g, '$1$2')
      .replace(/\s+/g, ' ')
      .trim();
    return flat.length > 110 ? `${flat.slice(0, 109)}…` : flat;
  };
  function syncThoughtFade(body) {
    if (!body) return;
    body.dataset.fadeTop = body.scrollTop > 4 ? '1' : '0';
    body.dataset.fadeBottom = body.scrollHeight - body.scrollTop - body.clientHeight > 6 ? '1' : '0';
  }
  function startThought() {
    foldThought({ immediate: effectiveDetailLevel() <= 3 });
    foldToolSteps();
    const fold = document.createElement('details');
    fold.className = 'thought-fold is-live';
    fold.open = true;
    const summary = document.createElement('summary');
    summary.setAttribute('aria-label', 'Thought process');
    const icon = document.createElement('span');
    icon.className = 'thought-icon';
    icon.innerHTML = THOUGHT_ICON;
    const label = document.createElement('span');
    label.className = 'thought-label';
    label.textContent = 'Thought process';
    const preview = document.createElement('span');
    preview.className = 'thought-preview';
    const time = document.createElement('span');
    time.className = 'thought-time';
    summary.append(icon, label, preview, time);
    const body = document.createElement('div');
    body.className = 'thought-body';
    fold.append(summary, body);
    const host = turnHost();
    host.insertBefore(fold, pendingEl.isConnected && pendingEl.parentNode === host ? pendingEl : null);
    liveThought = { fold, body, preview, time, text: '', startedAt: Date.now(), pinned: true };
    syncPriorThoughtFolds(host);
    body.addEventListener('scroll', () => {
      if (liveThought && liveThought.body === body) liveThought.pinned = body.scrollHeight - body.scrollTop - body.clientHeight < 8;
      syncThoughtFade(body);
    }, { passive: true });
    fold.addEventListener('toggle', () => { if (fold.open) requestAnimationFrame(() => syncThoughtFade(body)); });
    syncPending();
  }
  function appendThought(text) {
    if (!text) return;
    if (!liveThought) {
      if (!text.trim()) return;
      startThought();
    }
    liveThought.text += text;
    liveThought.body.replaceChildren(buildMessageBody(liveThought.text.trim()));
    if (liveThought.pinned) liveThought.body.scrollTop = liveThought.body.scrollHeight; // the newest words stay in view unless you scrolled up to re-read
    syncThoughtFade(liveThought.body);
    scrollTranscriptToEnd();
  }
  /** Ends the live shimmer when tool usage starts, while keeping the thought card open to read. */
  function settleThought() {
    if (!liveThought) return;
    const thought = liveThought;
    liveThought = null;
    if (!thought.text.trim()) { thought.fold.remove(); syncPending(); return; }
    thought.fold.classList.remove('is-live');
    thought.fold.querySelector('.thought-label').textContent = 'Thought process';
    thought.preview.textContent = thoughtPreview(thought.text);
    const ms = Date.now() - thought.startedAt;
    thought.time.textContent = ms >= 1000 ? formatDuration(ms) : '';
    openThought = thought;
    syncPending();
  }
  function collapseTodoCard(card, { immediate = false, onDone } = {}) {
    if (!card) return;
    if (openTodo === card) openTodo = null;
    const body = card.querySelector('.tool-body');
    if (!card.open || card.classList.contains('is-closing')) { syncPending(); onDone?.(); return; }
    if (immediate || REDUCED_MOTION.matches || !card.isConnected || !body) {
      card.open = false;
      card.classList.remove('is-closing');
      if (body) body.style.maxHeight = '';
      syncPending();
      onDone?.();
      return;
    }
    body.style.maxHeight = `${body.getBoundingClientRect().height}px`;
    void body.offsetHeight;
    card.classList.add('is-closing');
    body.style.maxHeight = '0px';
    const done = () => {
      card.open = false;
      card.classList.remove('is-closing');
      body.style.maxHeight = '';
      syncPending();
      onDone?.();
    };
    body.addEventListener('transitionend', done, { once: true });
    setTimeout(() => { if (card.classList.contains('is-closing')) done(); }, 420);
  }
  function foldThought({ immediate = false } = {}) {
    const thought = liveThought || openThought;
    if (!thought) return;
    const wasLive = thought === liveThought;
    liveThought = null;
    openThought = null;
    const { fold, body, preview, time, text, startedAt } = thought;
    if (!text.trim()) { fold.remove(); syncPending(); return; }
    if (wasLive) {
      fold.classList.remove('is-live');
      fold.querySelector('.thought-label').textContent = 'Thought process';
      preview.textContent = thoughtPreview(text);
      const ms = Date.now() - startedAt;
      time.textContent = ms >= 1000 ? formatDuration(ms) : '';
    }
    body.scrollTop = 0;
    if (!fold.open) { syncPending(); return; }
    if (immediate || REDUCED_MOTION.matches || !fold.isConnected || !body) {
      fold.open = false;
      fold.classList.remove('is-closing');
      if (body) body.style.maxHeight = '';
      syncPending();
      return;
    }
    const height = body.getBoundingClientRect().height;
    body.style.maxHeight = `${height}px`;
    void body.offsetHeight;
    fold.classList.add('is-closing');
    body.style.maxHeight = '0px';
    const done = () => { fold.open = false; fold.classList.remove('is-closing'); body.style.maxHeight = ''; syncPending(); };
    body.addEventListener('transitionend', done, { once: true });
    setTimeout(() => { if (fold.classList.contains('is-closing')) done(); }, 420);
  }
  function resetThought() { foldThought({ immediate: true }); openTodo = null; }
  function syncPending() {
    const host = turnHost();
    const last = [...host.children].reverse().find((el) => el !== pendingEl);
    const show = (Boolean(startWait()) || (busy && !isCompacting && !liveThought && Boolean(last))) && !last?.matches('.approval-card, .question-card');
    if (show && host.lastElementChild === pendingEl) { syncPendingClockTick(); return; }
    if (show && host.lastElementChild !== pendingEl) {
      pendingEl.classList.toggle('is-entering', !pendingEl.isConnected);
      host.appendChild(pendingEl);
      for (const anim of pendingEl.getAnimations({ subtree: true })) {
        if (anim.animationName?.startsWith('pending-') && anim.animationName !== 'pending-in') anim.startTime = 0;
      }
      scrollTranscriptToEnd();
    }
    else if (!show && pendingEl.isConnected) pendingEl.remove();
    renderPendingClock();
    syncPendingClockTick();
  }
  new MutationObserver(syncPending).observe(transcriptEl, { childList: true, subtree: true });

  let lastTurn = null; // P17-I: what an upstream_error card's Retry resends
  function dispatchTurn(turn, steer = true) { // steer false: a queued turn taking its turn, which the host lines up behind whatever it has running
    lastTurn = turn;
    if (turn.modelId !== activeModelId) selectModel(turn.modelId);
    if (emptyMascot) {
      const isVisibleFreshChat = transcriptEl && !transcriptEl.querySelector('.msg-user, .msg-assistant, .compact-divider, .chat-turn');
      if (isVisibleFreshChat) emptyMascot.launch();
      else emptyMascot.dispose();
      emptyMascot = null;
    }
    appendUserMessage(turn.text, undefined, turn.files, { clientTurnId: turn.id });
    dropUndo(); // the last turn's undo is only for the last turn
    if (navigator.onLine === false) {
      const targetAgent = optionFor(turn.modelId)?.agent || (activeAgent !== 'auto' ? activeAgent : '');
      appendUpstreamErrorCard({ agent: targetAgent, kind: 'offline', detail: 'No Wi-Fi or internet connection detected.' });
      return;
    }
    setBusy(true);
    vscode.postMessage({ type: 'send', chatId: currentChatId, clientTurnId: turn.id, modelId: turn.modelId, text: turn.text, promptTitle: turn.promptTitle, attachments: turn.attachments, submit: true, steer, retry: Boolean(turn.retry), verify: Boolean(turn.verify), pipeline: Boolean(turn.pipeline), planMode: Boolean(turn.planMode) });
  }

  function appendInterruptedPill(reason) {
    foldSteps();
    appendNotice(reason === 'recovered_incomplete' ? 'Recovered output · No completed reply was recorded'
      : reason === 'host_shutdown' ? 'Interrupted by IDE restart · Saved output restored' : 'Interrupted by user', null, { kind: 'interrupted' });
  }

  // Closes the running turn out in this window right away; the host's own
  // turn_complete for it (if the process was still alive) is then swallowed.
  function interruptLocally() {
    awaitingInterruptAck = true;
    if (isCompacting) { finishCompactDivider('interrupted'); isCompacting = false; }
    for (const [id, card] of pendingCards) { if (card.dataset.deferred === 'true') continue; settleCard(card, 'Turn stopped', 'denied'); pendingCards.delete(id); }
    document.querySelectorAll('.tool-card.is-running').forEach((card) => {
      finishToolCard(card, { output: rawToolOutput(card) });
      card.classList.add('is-cancelled');
    });
    foldThought({ immediate: true }); // what it was thinking when stopped stays readable
    appendInterruptedPill();
    endAssistantTurn();
    collapseTurn(turnAnchor, Date.now() - turnStartedAt);
    turnAnchor = null;
    setBusy(false);
  }

  function stopTurn() {
    if (!busy) return;
    vscode.postMessage({ type: 'stop' });
    interruptLocally();
    if (turnQueue.length) { queuePaused = true; renderTurnQueue(); }
  }

  function steerTurn(turn) {
    if (busy) interruptLocally(); // the host interrupts the process itself when the send lands
    dispatchTurn(turn);
  }

  const queueStrip = document.createElement('div');
  queueStrip.className = 'turn-queue-strip island-bud';
  queueStrip.hidden = true;
  queueStrip.setAttribute('aria-label', 'Queued turns');
  // Inside the dock, so it fuses with the pill (docs/dynamic-island-composer-spec.md).
  document.querySelector('.compose-row').prepend(queueStrip);
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => !queueStrip.hidden && updateQueueMaxHeight()).observe(queueStrip);

  // ---------- "Getting ready": what a start is waiting on ----------
  // After a cold start the model list, usage, a CLI update or memory can hold a prompt before the turn begins.
  // The host announces long waits (startWaiting) through the same status renderer as Thinking.
  function refreshStartWait() {
    syncPending();
    if (pendingEl.isConnected) renderPendingClock();
    refreshQueueHeading();
  }
  function refreshQueueHeading() {
    const heading = queueStrip.querySelector('.turn-queue-head > span');
    if (!heading) return;
    const label = turnQueueTitle();
    if (heading.textContent !== label) heading.textContent = label;
  }
  function clearStartWait(wait) {
    clearTimeout(wait.timer);
    wait.state = null;
  }
  function showStartWait({ source, stage, label, since, progress }) {
    const wait = source === 'scheduler' ? startWaits.scheduler : startWaits.turn;
    clearTimeout(wait.timer);
    if (!stage) {
      if (wait.state) wait.timer = setTimeout(() => { clearStartWait(wait); refreshStartWait(); }, 180);
      return;
    }
    wait.state = {
      source, stage, label: label || '', since: since || Date.now(),
      progress: Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : null,
    };
    refreshStartWait();
  }

  // P17-L: hairline icons, no emoji.
  const queueSvg = (d) => `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const QUEUE_ICONS = {
    send: queueSvg('<path d="M3 8h9.5"/><path d="M8.75 4.25 12.5 8l-3.75 3.75"/>'),
    up: queueSvg('<path d="m4.5 9.75 3.5-3.5 3.5 3.5"/>'),
    down: queueSvg('<path d="m4.5 6.25 3.5 3.5 3.5-3.5"/>'),
    edit: PENCIL_SVG,
    remove: queueSvg(TRASH_PATH),
    unschedule: queueSvg('<path d="M5.5 3 2.5 6l3 3"/><path d="M2.5 6h6.75a4 4 0 0 1 0 8H7"/>'),
    pause: queueSvg('<path d="M5.5 4v8M10.5 4v8"/>'),
    play: queueSvg('<path d="m5.5 3.5 7 4.5-7 4.5z"/>'),
    search: queueSvg('<circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/>'),
    close: queueSvg('<path d="m4.5 4.5 7 7m0-7-7 7"/>'),
    combine: queueSvg('<path d="M2 3.5h2.5M2 8h2.5M2 12.5h2.5"/><path d="M4.5 3.5c1.8 0 2.2 1.8 3.5 2.4M4.5 12.5c1.8 0 2.2-1.8 3.5-2.4M4.5 8H8"/><rect x="8.5" y="4.75" width="5.5" height="6.5" rx="1.6"/>'),
    split: queueSvg('<path d="M2.5 8H6l2-3.5h5.5"/><path d="M6 8l2 3.5h5.5"/><path d="m11.5 2.75 2 1.75-2 1.75"/><path d="m11.5 9.75 2 1.75-2 1.75"/>'),
    sparkle: queueSvg('<path d="M8 2.2 9.4 6.6 13.8 8 9.4 9.4 8 13.8 6.6 9.4 2.2 8 6.6 6.6Z"/>'),
  };
  let queueSearchOpen = false;
  let queueSearchQuery = '';
  let queueSearchCurrentKey = '';
  function cleanQueueFileName(file) {
    const raw = typeof file === 'string' ? file : (file?.name || file?.path || '');
    return shownName(raw) || baseName(raw);
  }
  function queueEntrySearchMatch(entry, scheduled, query) {
    const re = buildHistoryHighlightRegex(query);
    if (!re) return null;
    const prompt = (scheduled ? entry.prompt : entry.text) || '';
    const parsed = extractLeadingQuotes(prompt);
    const body = parsed.body || '';
    const files = entry.files || (scheduled ? (entry.attachments || []).map(file => ({ name: file.name, mime: file.mimeType, path: file.path })) : []);
    const quotes = parsed.quotes || [];
    const skills = parsed.skills || [];

    // 1. Prompt body: pick the exact line containing the searched term, windowing long lines so the match is always visible.
    if (body) {
      const lines = body.split(/\r?\n/);
      for (const rawLine of lines) {
        const line = rawLine.replace(/\s+/g, ' ').trim();
        if (!line) continue;
        re.lastIndex = 0;
        const hit = re.exec(line);
        if (hit) {
          const snippet = queueSearchLine(line, hit.index);
          return { kind: 'body', snippet };
        }
      }
      // Fallback for multi-line whitespace-spanning queries.
      re.lastIndex = 0;
      const flattened = body.replace(/\s+/g, ' ').trim();
      const hit = re.exec(flattened);
      if (hit) {
        return { kind: 'body', snippet: queueSearchLine(flattened, hit.index) };
      }
    }

    re.lastIndex = 0;
    if (entry.promptTitle && re.test(entry.promptTitle)) return { kind: 'body', snippet: entry.promptTitle };

    // 2. Attached files / images (by clean display name or path).
    for (const file of files) {
      const clean = cleanQueueFileName(file);
      const rawPath = typeof file === 'string' ? file : (file?.path || '');
      re.lastIndex = 0;
      if (clean && re.test(clean)) {
        const isPhoto = file?.mime?.startsWith('image/') || CHAT_IMAGE_EXTS.has((clean.split('.').pop() || '').toLowerCase());
        return { kind: isPhoto ? 'photo' : 'other', badge: isPhoto ? 'photo' : 'other', matchText: clean };
      }
      re.lastIndex = 0;
      if (rawPath && re.test(rawPath)) {
        const isPhoto = file?.mime?.startsWith('image/') || CHAT_IMAGE_EXTS.has((clean.split('.').pop() || '').toLowerCase());
        return { kind: isPhoto ? 'photo' : 'other', badge: isPhoto ? 'photo' : 'other', matchText: extractLocalSnippet(rawPath, query, 64, 20) };
      }
    }

    // 3. Reply quotes (source or quoted line).
    for (const quote of quotes) {
      const qSource = String(quote.source || '');
      const qText = String(quote.text || '');
      re.lastIndex = 0;
      if (qSource && re.test(qSource)) return { kind: 'quote', badge: 'quote', matchText: qSource };
      for (const rawLine of qText.split(/\r?\n/)) {
        const line = rawLine.replace(/\s+/g, ' ').trim();
        if (!line) continue;
        re.lastIndex = 0;
        if (re.test(line)) {
          return { kind: 'quote', badge: 'quote', matchText: line.length > 84 ? extractLocalSnippet(line, query, 84, 24) : line };
        }
      }
    }

    // 4. Skills.
    for (const skill of skills) {
      re.lastIndex = 0;
      if (re.test(skill)) return { kind: 'skill', badge: 'skill', matchText: skill };
    }

    // 5. Model label.
    const option = optionFor(entry.modelId) || (scheduled && MODEL_OPTIONS.find(candidate => candidate.agent === entry.model)) || MODEL_OPTIONS[0];
    const modelText = [option?.label, option?.shortLabel].filter(Boolean).join(' ');
    re.lastIndex = 0;
    if (modelText && re.test(modelText)) return { kind: 'model', matchText: option?.shortLabel || option?.label || modelText };

    return null;
  }
  function renderQueueSearchHighlights({ scrollCurrent = false } = {}) {
    const query = queueSearchOpen ? queueSearchQuery.trim() : '';
    const wasSearching = queueStrip.classList.contains('is-searching');
    if (!query && !wasSearching) {
      const bar = queueStrip.querySelector('.turn-queue-search');
      if (bar) {
        if (bar.classList.contains('is-empty')) bar.classList.remove('is-empty');
        const countEl = bar.querySelector('.turn-queue-search-count');
        if (countEl && countEl.textContent !== '') countEl.textContent = '';
        const prevBtn = bar.querySelector('[data-qfind="prev"]');
        const nextBtn = bar.querySelector('[data-qfind="next"]');
        if (prevBtn && !prevBtn.disabled) prevBtn.disabled = true;
        if (nextBtn && !nextBtn.disabled) nextBtn.disabled = true;
      }
      return;
    }
    const rows = [...queueStrip.querySelectorAll('.turn-queue-item:not(.turn-queue-skeleton)')];
    const matches = [];
    for (const row of rows) {
      const hit = query ? queueEntrySearchMatch(row.queueEntry, row.classList.contains('is-scheduled'), query) : null;
      row._queueSearchHit = hit;
      if (hit) matches.push(row);
    }
    if (!matches.length) {
      queueSearchCurrentKey = '';
    } else if (!matches.some((row) => row.dataset.queueKey === queueSearchCurrentKey)) {
      queueSearchCurrentKey = matches[0].dataset.queueKey;
    }
    const currentIndex = matches.findIndex((row) => row.dataset.queueKey === queueSearchCurrentKey);
    if (wasSearching !== Boolean(query)) queueStrip.classList.toggle('is-searching', Boolean(query));
    for (const row of rows) {
      const hit = row._queueSearchHit;
      const isMatch = Boolean(hit);
      const isCurrent = isMatch && row.dataset.queueKey === queueSearchCurrentKey;
      const isDim = Boolean(query) && !isMatch;
      if (row.classList.contains('is-search-match') !== isMatch) row.classList.toggle('is-search-match', isMatch);
      if (row.classList.contains('is-search-current') !== isCurrent) row.classList.toggle('is-search-current', isCurrent);
      if (row.classList.contains('is-search-dim') !== isDim) row.classList.toggle('is-search-dim', isDim);
      row.querySelectorAll('.turn-queue-attach-part.is-search-hit').forEach((el) => el.classList.remove('is-search-hit'));
      if (hit?.badge) row.querySelector(`.turn-queue-attach-part.is-${hit.badge}`)?.classList.add('is-search-hit');
      const textEl = row.querySelector('.turn-queue-text');
      if (!textEl) continue;
      const baseText = row._queueBaseText || '';
      const renderKey = JSON.stringify([baseText, query, hit?.kind || '', hit?.snippet || hit?.matchText || '', isCurrent]);
      if (row.queueTextRenderKey === renderKey) continue;
      row.queueTextRenderKey = renderKey;
      if (!hit) {
        if (textEl.childElementCount > 0 || textEl.textContent !== baseText) textEl.textContent = baseText;
      } else if (hit.kind === 'body') {
        renderHighlightedText(textEl, hit.snippet, query);
      } else if (hit.matchText) {
        textEl.replaceChildren();
        const tag = document.createElement('span');
        tag.className = 'turn-queue-match-tag';
        renderHighlightedText(tag, hit.matchText, query);
        textEl.append(tag);
        if (baseText) {
          const rest = document.createElement('span');
          rest.className = 'turn-queue-match-rest';
          rest.textContent = baseText;
          textEl.append(rest);
        }
      } else if (textEl.childElementCount > 0 || textEl.textContent !== baseText) {
        textEl.textContent = baseText;
      }
      if (isCurrent) {
        textEl.querySelectorAll('mark.history-search-hit').forEach((m) => m.classList.add('is-current'));
      }
    }
    const bar = queueStrip.querySelector('.turn-queue-search');
    if (bar) {
      const countEl = bar.querySelector('.turn-queue-search-count');
      const prevBtn = bar.querySelector('[data-qfind="prev"]');
      const nextBtn = bar.querySelector('[data-qfind="next"]');
      const isEmpty = Boolean(query) && !matches.length;
      if (bar.classList.contains('is-empty') !== isEmpty) bar.classList.toggle('is-empty', isEmpty);
      const nextCount = !query ? '' : matches.length ? `${currentIndex + 1} of ${matches.length}` : '0 matches';
      if (countEl && countEl.textContent !== nextCount) countEl.textContent = nextCount;
      const noStep = matches.length < 2;
      if (prevBtn && prevBtn.disabled !== noStep) prevBtn.disabled = noStep;
      if (nextBtn && nextBtn.disabled !== noStep) nextBtn.disabled = noStep;
    }
    if (scrollCurrent && currentIndex >= 0) {
      matches[currentIndex].scrollIntoView({ block: 'nearest', behavior: REDUCED_MOTION.matches ? 'auto' : 'smooth' });
    }
  }
  function stepQueueSearch(delta) {
    if (!queueSearchOpen || !queueSearchQuery.trim()) return;
    const matches = [...queueStrip.querySelectorAll('.turn-queue-item.is-search-match')];
    if (!matches.length) return;
    const idx = matches.findIndex((row) => row.dataset.queueKey === queueSearchCurrentKey);
    const next = matches[(idx + delta + matches.length) % matches.length];
    queueSearchCurrentKey = next.dataset.queueKey;
    renderQueueSearchHighlights({ scrollCurrent: true });
  }
  // An empty search pill folds back into its button when you press anywhere else (rows swallow the focus change, so
  // this watches the press itself rather than blur).
  const collapseEmptyQueueSearch = (event) => {
    if (queueSearchQuery || event.target.closest?.('.turn-queue-search, .queue-search-btn')) return;
    setQueueSearchOpen(false, { focus: false });
  };
  function setQueueSearchOpen(open, { focus = true } = {}) {
    const next = Boolean(open);
    document.removeEventListener('pointerdown', collapseEmptyQueueSearch, true);
    if (next) document.addEventListener('pointerdown', collapseEmptyQueueSearch, true);
    const changed = queueSearchOpen !== next;
    queueSearchOpen = next;
    if (!next) {
      queueSearchQuery = '';
      queueSearchCurrentKey = '';
    }
    const head = queueStrip.querySelector('.turn-queue-head');
    const searchBtn = head?.querySelector('.queue-search-btn');
    const bar = head?.querySelector('.turn-queue-search');
    const input = bar?.querySelector('.turn-queue-search-input');
    if (searchBtn) {
      searchBtn.setAttribute('aria-expanded', String(next));
      searchBtn.hidden = next; // the pill takes the button's place
    }
    if (bar) bar.hidden = !next;
    if (input) {
      if (!next) input.value = '';
      else if (focus) { input.focus({ preventScroll: true }); input.select(); }
    }
    if (!next && changed && focus) searchBtn?.focus({ preventScroll: true });
    renderQueueSearchHighlights({ scrollCurrent: next && Boolean(queueSearchQuery.trim()) });
    updateQueueMaxHeight();
  }
  const queueAction = (type, details = {}) => {
    const chatId = details.chatId || currentChatId;
    if ((type === 'editQueuedTurn' || type === 'queueTurn') && details.turn?.id) {
      details = { ...details, turn: { ...details.turn, clientEditId: crypto.randomUUID() } };
      pendingQueueEdits.set(`${chatId}:${details.turn.id}`, { chatId, turn: details.turn, editing: details.editing === true });
    } else if (type === 'removeQueuedTurn' || type === 'steerQueuedTurn') pendingQueueEdits.delete(`${chatId}:${details.id}`);
    vscode.postMessage({ type, chatId, ...details });
  };

  // P17-M: the dragged row follows the pointer; siblings spring aside by one
  // row pitch (transform only, no reflow). On drop the queue re-renders in the
  // new order and the row FLIPs from where it was let go into its slot.
  // The new strip order (keys "turn:<id>" / "scheduled:<id>"): remembered per chat by the host, and each kind's own order
  // is also sent to its store, so a turn still runs after the ones above it and scheduled prompts keep their own priority.
  function applyQueueOrder(order, before) {
    if (order.join() === before.join()) return;
    queueOrder = order;
    pendingQueueOrder = { chatId: currentChatId, order: order.slice() };
    const idsOf = (keys, kind) => keys.filter((key) => key.startsWith(`${kind}:`)).map((key) => key.slice(kind.length + 1));
    const turnIds = idsOf(order, 'turn'), taskIds = idsOf(order, 'scheduled');
    if (turnIds.length > 1 && turnIds.join() !== idsOf(before, 'turn').join()) {
      const rank = new Map(turnIds.map((id, i) => [id, i]));
      turnQueue = turnQueue.slice().sort((a, b) => (rank.get(a.id) ?? 1e9) - (rank.get(b.id) ?? 1e9));
      queueAction('reorderQueuedTurns', { ids: turnIds });
    }
    if (taskIds.length > 1 && taskIds.join() !== idsOf(before, 'scheduled').join()) {
      const byId = new Map(scheduledHere().map((task) => [task.id, task]));
      const sorted = taskIds.map((id) => byId.get(id)).filter(Boolean);
      const moved = new Set(sorted.map((task) => task.id));
      let index = 0;
      schedulerTasks = schedulerTasks.map((task) => (moved.has(task.id) ? sorted[index++] : task));
      queueAction('reorderScheduledTasks', { ids: taskIds });
    }
    queueAction('setQueueOrder', { order });
  }
  // One list: queued turns and scheduled prompts are dragged among each other. Rows can differ in height (a wrapped prompt,
  function editQueueRow(row) {
    if (!row?.queueEntry) return;
    const now = performance.now();
    if (now - (row._editedAt || 0) < 400) return;
    row._editedAt = now;
    row._lastTap = null;
    if (row.classList.contains('is-scheduled')) vscode.postMessage({ type: 'unscheduleToComposer', taskId: row.queueEntry.id });
    else editQueuePrompt(row.queueEntry);
  }
  // a time label), so the slots come from each row's own measured box, not one shared pitch.
  // The whole row is the handle: anything that is not a control (the prompt text, empty space, the file badge) drags it.
  function startQueueDrag(event, row) {
    if (event.pointerType === 'touch') return;
    if (event.button !== 0 || event.target.closest('button, a, input, textarea, [role="button"]')) return;
    if (event.ctrlKey || event.metaKey || event.shiftKey) {
      event.preventDefault();
      handleQueueModifierClick(event, row);
      return;
    }
    event.preventDefault();
    const rows = [...queueStrip.querySelectorAll('.turn-queue-item:not(.turn-queue-skeleton)')];
    const from = rows.indexOf(row);
    if (from < 0) return;
    const keyOf = (r) => r.dataset.queueKey;
    // Grabbing a selected row carries the whole selection like one stack; grabbing any other row moves just that row.
    const isPicked = (r) => selectedQueueKeys.has(keyOf(r));
    const group = isPicked(row) && selectedQueueKeys.size >= 2 ? rows.filter(isPicked) : [row];
    const groupSet = new Set(group);
    const rest = rows.filter((r) => !groupSet.has(r));
    const tops = rows.map((r) => r.offsetTop), heights = rows.map((r) => r.offsetHeight);
    const topOf = new Map(rows.map((r, i) => [r, tops[i]]));
    const gap = rows.length > 1 ? Math.max(0, tops[1] - tops[0] - heights[0]) : 0;
    const last = rows.length - 1;
    const minDy = tops[0] - tops[from];
    const maxDy = tops[last] + heights[last] - heights[from] - tops[from];
    const restH = rest.map((r) => heights[rows.indexOf(r)]);
    const slotH = group.reduce((sum, r) => sum + heights[rows.indexOf(r)] + gap, 0);
    // Where each remaining row sits when the stack's slot is open before rest[t]. With one row this is exactly the old
    // one-step shift; with a stack the other picked rows leave their places and the list closes up around the slot.
    const layoutFor = (t) => {
      let y = tops[0];
      return rest.map((_, i) => {
        if (i === t) y += slotH;
        const at = y;
        y += restH[i] + gap;
        return at;
      });
    };
    const startX = event.clientX;
    const startY = event.clientY;
    const startScroll = queueStrip.scrollTop;
    const grip = row;
    let engaged = false;
    const chatId = currentChatId;
    const before = rows.map(keyOf);
    let to = rest.filter((r) => rows.indexOf(r) < from).length;
    let lastTo = -1;
    let dy = 0;
    let lastClientY = startY;
    let autoScrollRaf = 0;
    let lastFrameAt = 0;
    try { grip.setPointerCapture(event.pointerId); } catch {}

    const syncNumbers = (target) => {
      const live = [...rest.slice(0, target), ...group, ...rest.slice(target)];
      live.forEach((r, i) => {
        const label = `#${i + 1}`, num = r.querySelector('.turn-queue-num');
        if (num && num.textContent !== label) num.textContent = label;
      });
    };

    const update = () => {
      const scrollDelta = queueStrip.scrollTop - startScroll;
      dy = Math.max(minDy, Math.min(maxDy, (lastClientY - startY) + scrollDelta));
      row.style.translate = `0 ${dy}px`;
      const top = tops[from] + dy, bottom = top + heights[from];
      let layout = layoutFor(to);
      while (to < rest.length && bottom >= layout[to] + restH[to] / 2) layout = layoutFor(++to);
      while (to > 0 && top <= layout[to - 1] + restH[to - 1] / 2) layout = layoutFor(--to);
      rest.forEach((r, i) => {
        const shift = layout[i] - topOf.get(r);
        r.style.transform = shift ? `translateY(${shift}px)` : '';
      });
      for (const r of group) if (r !== row) r.style.transform = `translateY(${top - topOf.get(r)}px)`;
      if (to !== lastTo) {
        lastTo = to;
        syncNumbers(to);
      }
    };

    const stopAutoScroll = () => {
      if (autoScrollRaf) { cancelAnimationFrame(autoScrollRaf); autoScrollRaf = 0; }
      lastFrameAt = 0;
    };

    const autoScrollSpeed = () => {
      const maxScroll = queueStrip.scrollHeight - queueStrip.clientHeight;
      if (maxScroll <= 0) return 0;
      const rect = queueStrip.getBoundingClientRect();
      const edge = Math.min(36, rect.height * 0.25);
      if (lastClientY < rect.top + edge && queueStrip.scrollTop > 0) {
        return -Math.min(1.8, (rect.top + edge - lastClientY) / edge) * 420;
      }
      if (lastClientY > rect.bottom - edge && queueStrip.scrollTop < maxScroll) {
        return Math.min(1.8, (lastClientY - (rect.bottom - edge)) / edge) * 420;
      }
      return 0;
    };

    const tickAutoScroll = (now) => {
      autoScrollRaf = 0;
      if (!engaged) return;
      const speed = autoScrollSpeed();
      if (!speed) { lastFrameAt = 0; return; }
      const dt = lastFrameAt ? Math.min(0.05, (now - lastFrameAt) / 1000) : 1 / 60;
      lastFrameAt = now;
      const prev = queueStrip.scrollTop;
      queueStrip.scrollTop += speed * dt;
      if (queueStrip.scrollTop !== prev) update();
      autoScrollRaf = requestAnimationFrame(tickAutoScroll);
    };

    const maybeAutoScroll = () => {
      if (!engaged) return;
      if (autoScrollSpeed()) {
        if (!autoScrollRaf) { lastFrameAt = 0; autoScrollRaf = requestAnimationFrame(tickAutoScroll); }
      } else {
        stopAutoScroll();
      }
    };

    const engage = () => {
      engaged = true;
      row._lastTap = null;
      queueStrip.classList.add('is-sorting');
      for (const sibling of rows) sibling.classList.remove('is-entering');
      if (group.length > 1) {
        // The other picked rows fold into the grabbed one, which carries a count and a pile of cards behind it.
        for (const r of group) if (r !== row) r.classList.add('is-drag-follower');
        row.classList.add('is-drag-stack');
        const count = document.createElement('span');
        count.className = 'turn-queue-drag-count';
        count.textContent = String(group.length);
        row.append(count);
      } else if (selectedQueueKeys.size) clearQueueSelection();
      row.classList.add('is-dragging');
    };

    const move = (e) => {
      lastClientY = e.clientY;
      if (!engaged) { if (Math.abs(e.clientY - startY) < 4) return; engage(); }
      update();
      maybeAutoScroll();
    };

    const onScroll = () => {
      if (!engaged) engage();
      update();
    };

    const onWheel = (e) => {
      const maxScroll = queueStrip.scrollHeight - queueStrip.clientHeight;
      if (maxScroll <= 0) return;
      let delta = e.deltaY;
      if (e.deltaMode === 1) delta *= 24;
      else if (e.deltaMode === 2) delta *= queueStrip.clientHeight;
      if (!delta) return;
      e.preventDefault();
      if (!engaged) engage();
      const prev = queueStrip.scrollTop;
      queueStrip.scrollTop = Math.max(0, Math.min(maxScroll, prev + delta));
      if (queueStrip.scrollTop !== prev) update();
    };

    const up = (e) => {
      stopAutoScroll();
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', up);
      grip.removeEventListener('pointercancel', up);
      queueStrip.removeEventListener('scroll', onScroll);
      window.removeEventListener('wheel', onWheel, { capture: true });
      if (!engaged) {
        if (e?.type === 'pointerup' && Math.hypot(e.clientX - startX, e.clientY - startY) <= 10) {
          // A plain click only highlights the row (like a file in a list); Ctrl/Shift+click extend it.
          const key = row.dataset.queueKey;
          if (key && !row.queueEntry?.editing && !(selectedQueueKeys.size === 1 && selectedQueueKeys.has(key))) {
            selectedQueueKeys.clear();
            selectedQueueKeys.add(key);
            lastSelectedQueueKey = key;
            syncQueueSelectionUi();
          }
          const now = performance.now();
          const prev = row._lastTap;
          if (prev && now - prev.at <= 380 && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) <= 18) editQueueRow(row);
          else row._lastTap = { at: now, x: e.clientX, y: e.clientY };
        } else {
          row._lastTap = null;
        }
        return;
      }
      const letGoAt = tops[from] + dy;
      row.classList.remove('is-dragging', 'is-drag-stack');
      row.querySelector('.turn-queue-drag-count')?.remove();
      row.style.translate = '';
      // Rows are already sitting in their final slots (their transforms say so); clear those without a transition so
      // re-inserting them in the new order does not replay the shift.
      for (const r of rows) { r.style.transition = 'none'; r.style.transform = ''; r.classList.remove('is-drag-follower'); }
      if (chatId !== currentChatId) { for (const r of rows) r.style.transition = ''; return; }
      const scrollAfter = queueStrip.scrollTop;
      const order = [...rest.slice(0, to), ...group, ...rest.slice(to)].map(keyOf);
      applyQueueOrder(order, before);
      renderTurnQueue();
      queueStrip.scrollTop = scrollAfter;
      const pickedKeys = new Set(group.map(keyOf));
      for (const settled of queueStrip.querySelectorAll('.turn-queue-item')) {
        settled.style.transition = 'none';
        if (pickedKeys.has(keyOf(settled))) settled.style.transform = `translateY(${letGoAt - settled.offsetTop}px)`;
      }
      queueStrip.getBoundingClientRect();
      for (const settled of queueStrip.querySelectorAll('.turn-queue-item')) { settled.style.transition = ''; settled.style.transform = ''; }
      setTimeout(() => queueStrip.classList.remove('is-sorting'), 420);
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up);
    grip.addEventListener('pointercancel', up);
    queueStrip.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('wheel', onWheel, { passive: false, capture: true });
  }
  // The up / down arrows beside a row's number: the same reorder as dragging, one step at a time. The row slides to its new slot
  // (a FLIP, like a dropped drag), and the arrow keeps keyboard focus even though its row is re-inserted.
  function moveQueueRow(row, delta, focusSelector = '.turn-queue-text') {
    const rows = [...queueStrip.querySelectorAll('.turn-queue-item:not(.turn-queue-skeleton)')];
    const before = rows.map((r) => r.dataset.queueKey);
    const from = before.indexOf(row.dataset.queueKey), to = from + delta;
    if (from < 0 || to < 0 || to >= rows.length) return;
    const tops = new Map(rows.map((r) => [r.dataset.queueKey, r.offsetTop]));
    const order = before.slice();
    order.splice(to, 0, ...order.splice(from, 1));
    applyQueueOrder(order, before);
    renderTurnQueue();
    const moved = [...queueStrip.querySelectorAll('.turn-queue-item:not(.turn-queue-skeleton)')];
    if (!REDUCED_MOTION.matches) {
      queueStrip.classList.add('is-sorting');
      for (const r of moved) {
        r.classList.remove('is-entering');
        const dy = (tops.get(r.dataset.queueKey) ?? r.offsetTop) - r.offsetTop;
        if (dy) { r.style.transition = 'none'; r.style.transform = `translateY(${dy}px)`; }
      }
      queueStrip.getBoundingClientRect();
      for (const r of moved) { r.style.transition = ''; r.style.transform = ''; }
      setTimeout(() => queueStrip.classList.remove('is-sorting'), 420);
    }
    const settled = moved.find((r) => r.dataset.queueKey === row.dataset.queueKey);
    settled?.querySelector(focusSelector)?.focus();
  }
  // Undo stack for deleted queued/scheduled prompts so Ctrl+Z restores the prompt to its exact previous slot.
  const deletedQueueStack = [];
  const MAX_QUEUE_UNDO = 20;
  function deleteQueueRow(row, scheduled) {
    const entry = row?.queueEntry;
    if (!entry) return;
    const rows = [...queueStrip.querySelectorAll('.turn-queue-item:not(.turn-queue-skeleton)')];
    const combinedOrder = rows.map((r) => r.dataset.queueKey).filter(Boolean);
    if (scheduled) {
      deletedQueueStack.push({ kind: 'scheduled', chatId: currentChatId, task: structuredClone(entry), combinedOrder });
      if (deletedQueueStack.length > MAX_QUEUE_UNDO) deletedQueueStack.shift();
      vscode.postMessage({ type: 'cancelScheduledTask', taskId: entry.id });
    } else {
      const turnIndex = turnQueue.findIndex((item) => item.id === entry.id);
      deletedQueueStack.push({
        kind: 'turn',
        chatId: currentChatId,
        turn: structuredClone(entry),
        turnIndex: turnIndex >= 0 ? turnIndex : turnQueue.length,
        combinedOrder,
      });
      if (deletedQueueStack.length > MAX_QUEUE_UNDO) deletedQueueStack.shift();
      queueAction('removeQueuedTurn', { id: entry.id });
      turnQueue = turnQueue.filter((item) => item.id !== entry.id);
      renderTurnQueue();
    }
    showToast('Prompt removed from queue · Ctrl+Z to undo');
  }
  function undoDeletedQueuePrompt({ grouping = false } = {}) {
    let idx = -1;
    for (let i = deletedQueueStack.length - 1; i >= 0; i--) {
      if (deletedQueueStack[i].chatId === currentChatId && (!grouping || deletedQueueStack[i].kind === 'combineBatch')) { idx = i; break; }
    }
    if (idx < 0) return false;
    const [saved] = deletedQueueStack.splice(idx, 1);
    if (saved.kind === 'combineBatch') {
      queueAction('restoreQueuedBatch', {
        chatId: saved.chatId,
        beforeTurns: saved.beforeTurns,
        beforeOrder: saved.beforeOrder,
        afterIds: saved.afterIds,
        afterRevision: saved.afterRevision,
      });
      renderTurnQueue();
      return true;
    }
    if (saved.kind === 'modelBatch') {
      const live = new Set([...turnQueue.map((t) => t.id), ...scheduledHere().map((t) => t.id)]);
      const restore = saved.prev.filter((entry) => live.has(entry.id));
      applyQueuedModels(restore);
      showToast(`Restored the model for ${restore.length} prompt${restore.length === 1 ? '' : 's'}`);
      return true;
    }
    if (saved.kind === 'deleteBatch') {
      const items = Array.isArray(saved.items) ? saved.items : [];
      for (const item of [...items].sort((a, b) => a.turnIndex - b.turnIndex)) {
        const turn = item.turn;
        if (!turnQueue.some((t) => t.id === turn.id)) {
          const at = Math.max(0, Math.min(item.turnIndex, turnQueue.length));
          turnQueue.splice(at, 0, turn);
        }
        queueAction('restoreQueuedTurn', {
          turn: { ...turn, attachments: (turn.files || []).map((file) => file.path).filter(Boolean) },
          index: item.turnIndex,
          order: saved.combinedOrder,
        });
      }
      if (Array.isArray(saved.combinedOrder) && saved.combinedOrder.length) queueOrder = saved.combinedOrder.slice();
      renderTurnQueue();
      showToast(`Restored ${items.length} prompts to queue`);
      return true;
    }
    if (saved.kind === 'scheduled') {
      if (Array.isArray(saved.combinedOrder) && saved.combinedOrder.length) queueOrder = saved.combinedOrder.slice();
      vscode.postMessage({ type: 'restoreScheduledTask', chatId: saved.chatId, taskId: saved.task.id, order: saved.combinedOrder });
      showToast('Restored prompt to queue');
      return true;
    }
    const turn = saved.turn;
    if (!turnQueue.some((item) => item.id === turn.id)) {
      const at = Math.max(0, Math.min(saved.turnIndex, turnQueue.length));
      turnQueue.splice(at, 0, turn);
    }
    if (Array.isArray(saved.combinedOrder) && saved.combinedOrder.length) queueOrder = saved.combinedOrder.slice();
    renderTurnQueue();
    queueAction('restoreQueuedTurn', {
      turn: { ...turn, attachments: (turn.files || []).map((file) => file.path).filter(Boolean) },
      index: saved.turnIndex,
      order: saved.combinedOrder,
    });
    showToast('Restored prompt to queue');
    return true;
  }
  window.addEventListener('keydown', (event) => {
    if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== 'z') return;
    if (!deletedQueueStack.some((item) => item.chatId === currentChatId)) return;
    if (document.querySelector('.markup-overlay')) return;
    const active = document.activeElement;
    if (active === promptInput) {
      if (promptInput.value) return;
    } else if (active?.matches?.('input, textarea, [contenteditable="true"]')) {
      return;
    }
    if (undoDeletedQueuePrompt()) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);

  // ---------- Queue multi-select, Combine Preview modal & Auto "Group similar" ----------
  const selectedQueueKeys = new Set();
  let lastSelectedQueueKey = null;

  function clientCombineCheck(ids) {
    const idSet = new Set(ids);
    const chosen = turnQueue.filter((t) => idSet.has(t.id) && !t.editing);
    if (chosen.length < 2) return { ok: false, reason: 'Select at least 2 queued prompts to combine.' };
    for (const t of chosen) {
      const parsed = extractLeadingQuotes(t.text || '');
      const body = (parsed.body || '').trim();
      if (!body && !parsed.quotes.length && !(t.files?.length || t.attachments?.length)) {
        return { ok: false, reason: 'Empty prompts cannot be combined.' };
      }
      if (/^\/[a-z][a-z0-9_-]*(\s|$)/i.test(body)) {
        return { ok: false, reason: 'Slash commands cannot be combined.' };
      }
      if (!t.modelId) {
        return { ok: false, reason: 'Choose a model or Auto for each prompt first.' };
      }
    }
    const base = chosen[0];
    const skillsOf = (t) => extractLeadingQuotes(t.text || '').skills.map((s) => s.toLowerCase()).sort().join(',');
    const baseSkills = skillsOf(base);
    for (const t of chosen.slice(1)) {
      if ((t.modelId || '') !== (base.modelId || '')) return { ok: false, reason: 'Selected prompts use different models.' };
      if (Boolean(t.planMode) !== Boolean(base.planMode)) return { ok: false, reason: 'Cannot mix Plan Mode and normal prompts.' };
      if (Boolean(t.pipeline) !== Boolean(base.pipeline)) return { ok: false, reason: 'Cannot mix Architect pipeline and normal prompts.' };
      if (Boolean(t.verify) !== Boolean(base.verify)) return { ok: false, reason: 'Cannot mix Auto-Verify and non-verify prompts.' };
      if (skillsOf(t) !== baseSkills) return { ok: false, reason: 'Selected prompts use different skills.' };
    }
    return { ok: true, reason: '' };
  }

  const selectedQueuedIds = () => [...selectedQueueKeys].filter(key => key.startsWith('turn:')).map(key => key.slice(5));

  function syncQueueSelectionUi() {
    const liveKeys = new Set([
      ...turnQueue.filter(turn => !turn.editing).map(turn => `turn:${turn.id}`),
      ...scheduledHere().filter(task => !task.editing).map(task => `scheduled:${task.id}`),
    ]);
    for (const key of selectedQueueKeys) if (!liveKeys.has(key)) selectedQueueKeys.delete(key);
    if (!liveKeys.has(lastSelectedQueueKey)) lastSelectedQueueKey = null;
    for (const row of queueStrip.querySelectorAll('.turn-queue-item:not(.turn-queue-skeleton)')) {
      const sel = selectedQueueKeys.has(row.dataset.queueKey);
      if (row.classList.contains('is-selected') !== sel) row.classList.toggle('is-selected', sel);
      if (sel) {
        if (row.getAttribute('aria-selected') !== 'true') row.setAttribute('aria-selected', 'true');
      } else if (row.hasAttribute('aria-selected')) {
        row.removeAttribute('aria-selected');
      }
    }
    const bar = queueStrip.querySelector('.turn-queue-select-bar');
    if (bar) {
      const count = selectedQueueKeys.size;
      const hideBar = count < 2;
      if (bar.hidden !== hideBar) bar.hidden = hideBar;
      if (!hideBar) {
        const ids = selectedQueuedIds();
        const combineBtn = bar.querySelector('.qc-combine-btn');
        const moveBtn = bar.querySelector('.qc-move-selection-btn');
        const combineAvailable = ids.length === count;
        combineBtn.hidden = !combineAvailable;
        const check = combineAvailable ? clientCombineCheck(ids) : null;
        moveBtn.hidden = check?.ok === true;
        const moveLabel = `Move ${count} to top`;
        if (moveBtn.textContent !== moveLabel) moveBtn.textContent = moveLabel;
        if (check) {
          const label = `Combine ${count}`;
          if (combineBtn.textContent !== label) combineBtn.textContent = label;
          if (combineBtn.disabled !== !check.ok) combineBtn.disabled = !check.ok;
          const title = check.ok ? `Combine ${count} selected prompts` : check.reason;
          if (combineBtn.title !== title) combineBtn.title = title;
        }
      }
    }
  }

  function clearQueueSelection() {
    if (!selectedQueueKeys.size && !lastSelectedQueueKey) return;
    selectedQueueKeys.clear();
    lastSelectedQueueKey = null;
    syncQueueSelectionUi();
  }

  function handleQueueModifierClick(event, row) {
    const key = row.dataset.queueKey;
    if (!key || row.queueEntry?.editing) return;
    const selectableRows = [...queueStrip.querySelectorAll('.turn-queue-item:not(.turn-queue-skeleton)')].filter(item => !item.queueEntry?.editing);
    if (event.shiftKey) {
      const clickedIdx = selectableRows.indexOf(row);
      const anchorIdx = lastSelectedQueueKey ? selectableRows.findIndex((r) => r.dataset.queueKey === lastSelectedQueueKey) : clickedIdx;
      const from = Math.min(clickedIdx, anchorIdx < 0 ? clickedIdx : anchorIdx);
      const to = Math.max(clickedIdx, anchorIdx < 0 ? clickedIdx : anchorIdx);
      if (!event.ctrlKey && !event.metaKey) selectedQueueKeys.clear();
      for (let i = from; i <= to; i++) {
        const rid = selectableRows[i]?.dataset.queueKey;
        if (rid) selectedQueueKeys.add(rid);
      }
      if (!lastSelectedQueueKey) lastSelectedQueueKey = key;
    } else if (event.ctrlKey || event.metaKey) {
      if (selectedQueueKeys.has(key)) selectedQueueKeys.delete(key);
      else selectedQueueKeys.add(key);
      lastSelectedQueueKey = key;
    }
    syncQueueSelectionUi();
  }

  // Change model for queued prompts: a small menu opens right where you clicked (the pill or the right-click spot), lists the
  // favorite models plus Auto, and writes the pick to every selected prompt at once. Ctrl+Z puts each previous model back.
  // Rows a model change covers: the whole selection when this row is part of it, otherwise just this row. Queued and
  // scheduled prompts alike, as { kind, id, modelId }.
  function queuedTurnsFor(row) {
    const live = new Map([
      ...turnQueue.filter((t) => !t.editing).map((t) => [`turn:${t.id}`, { kind: 'turn', id: t.id, modelId: t.modelId }]),
      ...scheduledHere().filter((t) => !t.editing).map((t) => [`scheduled:${t.id}`, { kind: 'scheduled', id: t.id, modelId: t.modelId || t.model }]),
    ]);
    const group = selectedQueueKeys.has(row.dataset.queueKey) && selectedQueueKeys.size >= 2 ? [...selectedQueueKeys].map((key) => live.get(key)).filter(Boolean) : [];
    return group.length >= 2 ? group : [live.get(row.dataset.queueKey)].filter(Boolean);
  }
  function openQueueModelPicker(turns, x, y, anchor = null) {
    const models = new Set(turns.map((t) => t.modelId));
    const current = models.size === 1 ? [...models][0] : null;
    const visible = new Set([...MODEL_OPTIONS.map((option) => option.id), optionFor(activeModelId)?.id]);
    const options = availableModels.length ? [MODEL_OPTIONS[0], ...availableModels.filter((option) => visible.has(option.id))] : MODEL_OPTIONS;
    const entries = options.map((option) => ({
      icon: `<span class="queue-model-icon">${iconFor(brandOf(option))}</span>`,
      text: option.label, action: 'queueModel', selected: option.id === current,
      run: () => setQueuedModels(turns, option.id),
    }));
    const heading = turns.length > 1 ? `Use for ${turns.length} queued prompts` : 'Model for this prompt';
    showContextMenu(x, y, heading, entries, null, { heading, anchor, className: 'is-model-picker' });
  }
  // The pick always applies to every covered prompt, including ones that already use that model (they just stay as they are).
  function setQueuedModels(targets, modelId) {
    const prev = targets.map((t) => ({ kind: t.kind, id: t.id, modelId: t.modelId }));
    if (!prev.length) return;
    const name = (optionFor(modelId) || MODEL_OPTIONS[0]).label;
    deletedQueueStack.push({ kind: 'modelBatch', chatId: currentChatId, prev });
    if (deletedQueueStack.length > MAX_QUEUE_UNDO) deletedQueueStack.shift();
    applyQueuedModels(prev.map((entry) => ({ kind: entry.kind, id: entry.id, modelId })));
    showToast(`${prev.length} prompt${prev.length === 1 ? '' : 's'} now use ${name} · Ctrl+Z to undo`);
  }
  // The webview is the truth for a model pick: it shows at once, and a host snapshot that still carries the old model
  // (it arrives before the host has applied the change) is overlaid with the pick until the host agrees or 15 s pass.
  const pendingModelPicks = new Map(); // `${kind}:${id}` -> { modelId, at }
  function overlayModelPicks() {
    if (!pendingModelPicks.size) return;
    const now = Date.now();
    const stale = (key, pick, current) => { if (now - pick.at > 15000 || current === pick.modelId) { pendingModelPicks.delete(key); return true; } return false; };
    for (const turn of turnQueue) {
      const key = `turn:${turn.id}`, pick = pendingModelPicks.get(key);
      if (pick && !stale(key, pick, turn.modelId)) turn.modelId = pick.modelId;
    }
    for (const task of schedulerTasks) {
      const key = `scheduled:${task.id}`, pick = pendingModelPicks.get(key);
      if (pick && !stale(key, pick, task.modelId)) { task.modelId = pick.modelId; task.model = pick.modelId === 'auto' ? 'auto' : (optionFor(pick.modelId)?.agent || task.model); }
    }
  }
  function applyQueuedModels(changes) {
    const turns = changes.filter((change) => change.kind !== 'scheduled');
    const scheduledChanges = changes.filter((change) => change.kind === 'scheduled');
    const picked = Date.now();
    for (const change of changes) pendingModelPicks.set(`${change.kind === 'scheduled' ? 'scheduled' : 'turn'}:${change.id}`, { modelId: change.modelId, at: picked });
    overlayModelPicks();
    if (turns.length) queueAction('setQueuedModels', { changes: turns.map(({ id, modelId }) => ({ id, modelId })) });
    if (scheduledChanges.length) vscode.postMessage({ type: 'setScheduledModels', changes: scheduledChanges.map(({ id, modelId }) => ({ id, modelId })) });
    renderTurnQueue();
  }
  function moveSelectedToTop() {
    const rows = [...queueStrip.querySelectorAll('.turn-queue-item:not(.turn-queue-skeleton)')];
    const before = rows.map((r) => r.dataset.queueKey);
    const picked = before.filter(key => selectedQueueKeys.has(key));
    if (!picked.length) return;
    const pickedSet = new Set(picked);
    const tops = new Map(rows.map((r) => [r.dataset.queueKey, r.offsetTop]));
    applyQueueOrder([...picked, ...before.filter((key) => !pickedSet.has(key))], before);
    renderTurnQueue();
    if (REDUCED_MOTION.matches) return;
    queueStrip.classList.add('is-sorting');
    const moved = [...queueStrip.querySelectorAll('.turn-queue-item:not(.turn-queue-skeleton)')];
    for (const r of moved) {
      r.classList.remove('is-entering');
      const delta = (tops.get(r.dataset.queueKey) ?? r.offsetTop) - r.offsetTop;
      if (delta) { r.style.transition = 'none'; r.style.transform = `translateY(${delta}px)`; }
    }
    queueStrip.getBoundingClientRect();
    for (const r of moved) { r.style.transition = ''; r.style.transform = ''; }
    setTimeout(() => queueStrip.classList.remove('is-sorting'), 420);
  }

  function deleteSelectedQueueRows() {
    const ids = selectedQueuedIds();
    if (!ids.length || ids.length !== selectedQueueKeys.size) return;
    const rows = [...queueStrip.querySelectorAll('.turn-queue-item:not(.turn-queue-skeleton)')];
    const combinedOrder = rows.map((r) => r.dataset.queueKey).filter(Boolean);
    const items = [];
    for (const id of ids) {
      const turnIndex = turnQueue.findIndex((t) => t.id === id);
      if (turnIndex < 0) continue;
      items.push({ turn: structuredClone(turnQueue[turnIndex]), turnIndex });
    }
    if (!items.length) return;
    deletedQueueStack.push({ kind: 'deleteBatch', chatId: currentChatId, items, combinedOrder });
    if (deletedQueueStack.length > MAX_QUEUE_UNDO) deletedQueueStack.shift();
    for (const { turn } of items) queueAction('removeQueuedTurn', { id: turn.id });
    const drop = new Set(items.map((item) => item.turn.id));
    turnQueue = turnQueue.filter((t) => !drop.has(t.id));
    clearQueueSelection();
    renderTurnQueue();
    showToast(`Removed ${items.length} prompts · Ctrl+Z to undo`);
  }

  window.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (!selectedQueueKeys.size) return;
    if (document.querySelector('.fs-modal:not([hidden]), .island-menu.is-open, .image-context-menu')) return;
    event.preventDefault();
    clearQueueSelection();
  });

  const QC_WARN_SVG = queueSvg('<path d="M8 2.6 14 13H2Z"/><path d="M8 6.6v3"/><path d="M8 11.4v.1"/>');
  const queueCompressModal = createModal('queueCompressModal', 'Combine prompts');
  queueCompressModal.el.classList.add('qc-modal');
  let qcSeq = 0;
  let qcState = null;

  function pauseQueueForCompress() {
    if (queuePaused) return false;
    queuePaused = true;
    queueAction('pauseTurnQueue', { paused: true });
    renderTurnQueue();
    renderComposerState();
    return true;
  }

  function onQueueCompressClosed() {
    const state = qcState;
    const auto = state?.mode === 'auto';
    vscode.postMessage({ type: 'cancelQueueCompress', requestId: state?.requestId, chatId: state?.chatId, resumeAuto: auto && state.autoPaused });
    const shouldResume = !auto && Boolean(state?.autoPaused);
    qcState = null;
    queueCompressModal.body.replaceChildren();
    queueCompressModal.count.textContent = '';
    if (shouldResume && queuePaused) {
      queuePaused = false;
      queueAction('pauseTurnQueue', { paused: false });
      renderTurnQueue();
      renderComposerState();
    }
  }

  function qcProviderLabel(provider) {
    if (provider === 'groq') return 'Groq';
    if (provider === 'cloudflare') return 'Cloudflare';
    if (provider === 'local') return 'Local';
    return 'Preview';
  }

  function qcLiveAfterCount(state) {
    if (!state || !Array.isArray(state.groups)) return state?.beforeCount || 0;
    const saved = state.groups.reduce((sum, g) => sum + (g.included ? Math.max(0, (g.sourceIds?.length || 0) - 1) : 0), 0);
    return Math.max(0, (state.beforeCount || 0) - saved);
  }

  function openQueueCompressManual(ids) {
    const check = clientCombineCheck(ids);
    if (!check.ok) { showToast(check.reason, { error: true }); return; }
    const requestId = `qc-${++qcSeq}`;
    const autoPaused = pauseQueueForCompress();
    qcState = {
      requestId,
      mode: 'manual',
      loading: true,
      applying: false,
      error: '',
      note: '',
      provider: 'local',
      beforeCount: turnQueue.length,
      groups: [],
      skipped: [],
      allowCrossOrder: false,
      autoPaused,
    };
    queueCompressModal.el.querySelector('h2').textContent = 'Combine prompts';
    renderQueueCompressModal();
    openModal(queueCompressModal);
    vscode.postMessage({ type: 'previewQueueCombine', chatId: currentChatId, ids, requestId });
  }

  function openQueueCompressAuto({ allowCrossOrder = false } = {}) {
    if (turnQueue.filter((t) => !t.editing).length < 2) {
      showToast('Queue at least 2 prompts to group similar items.');
      return;
    }
    const requestId = `qc-${++qcSeq}`;
    const autoPaused = qcState?.autoPaused ?? pauseQueueForCompress();
    qcState = {
      requestId,
      chatId: currentChatId,
      mode: 'auto',
      loading: true,
      applying: false,
      error: '',
      note: '',
      provider: '',
      beforeCount: turnQueue.length,
      groups: [],
      skipped: [],
      allowCrossOrder: Boolean(allowCrossOrder),
      autoPaused,
    };
    queueCompressModal.el.querySelector('h2').textContent = 'Group similar prompts';
    renderQueueCompressModal();
    if (queueCompressModal.el.hidden) openModal(queueCompressModal);
    vscode.postMessage({ type: 'suggestQueueGroups', chatId: currentChatId, requestId, allowCrossOrder: Boolean(allowCrossOrder) });
  }

  function renderQueueCompressModal() {
    const state = qcState;
    const body = queueCompressModal.body;
    const scrollTop = body.querySelector('.qc-scroll')?.scrollTop || 0;
    body.replaceChildren();
    if (!state) return;
    const textBtn = (label, onClick) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'qc-cancel-btn';
      btn.textContent = label;
      btn.addEventListener('click', onClick);
      return btn;
    };
    const closeSheet = () => closeModal(queueCompressModal.el);
    if (state.loading) {
      queueCompressModal.count.textContent = '';
      const box = document.createElement('div');
      box.className = 'qc-loading';
      box.setAttribute('role', 'status');
      box.innerHTML = `<span class="qc-spinner" aria-hidden="true"></span><strong>Reading ${state.beforeCount} queued prompt${state.beforeCount === 1 ? '' : 's'}</strong><span>Finding related prompts. The queue is paused for review.</span>`;
      box.append(textBtn('Cancel', closeSheet));
      body.append(box);
      return;
    }
    if (state.error) {
      queueCompressModal.count.textContent = '';
      const err = document.createElement('div');
      err.className = 'qc-empty is-error';
      const msg = document.createElement('p');
      msg.textContent = state.error;
      err.append(msg, textBtn('Close', closeSheet));
      body.append(err);
      return;
    }
    const scroll = document.createElement('div');
    scroll.className = 'qc-scroll';
    body.append(scroll);
    const afterCount = qcLiveAfterCount(state);
    const activeGroups = state.groups.filter((g) => g.included);
    queueCompressModal.count.textContent = state.groups.length ? `${state.beforeCount} → ${afterCount} prompts` : '';

    const lede = document.createElement('div');
    lede.className = 'qc-lede';
    const ledeText = document.createElement('p');
    ledeText.textContent = state.mode === 'manual'
      ? 'Review the combined prompt before it replaces the originals.'
      : `Checked by ${qcProviderLabel(state.provider)}.${state.autoPaused ? ' Queue paused while you review.' : ''}`;
    lede.append(ledeText);
    if (state.mode === 'auto') {
      const toggle = document.createElement('label');
      toggle.className = 'qc-switch';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = state.allowCrossOrder;
      cb.addEventListener('change', () => openQueueCompressAuto({ allowCrossOrder: cb.checked }));
      toggle.append(cb, document.createTextNode('Try non-adjacent prompts (can reorder the queue)'));
      lede.append(toggle);
    }
    if (state.note) {
      const note = document.createElement('p');
      note.style.flexBasis = '100%';
      note.textContent = state.note;
      lede.append(note);
    }
    scroll.append(lede);

    if (!state.groups.length) {
      const empty = document.createElement('div');
      empty.className = 'qc-empty';
      const msg = document.createElement('p');
      msg.textContent = state.allowCrossOrder
        ? 'No compatible similar prompts found to group right now.'
        : 'No neighbouring prompts fit together. Try grouping non-adjacent prompts above, or Ctrl+click rows to pick them yourself.';
      empty.append(msg);
      if (state.skipped.length) {
        const sk = document.createElement('p');
        sk.textContent = `${state.skipped.length} prompt${state.skipped.length === 1 ? '' : 's'} stay${state.skipped.length === 1 ? 's' : ''} separate because they are ineligible for grouping.`;
        empty.append(sk);
      }
      empty.append(textBtn('Close', closeSheet));
      scroll.append(empty);
      return;
    }

    const list = document.createElement('div');
    list.className = 'qc-groups';
    if (state.reveal) list.classList.add('qc-reveal');
    state.reveal = false;
    state.groups.forEach((group, groupIndex) => {
      const card = document.createElement('section');
      card.className = `qc-group${group.included ? '' : ' is-skipped'}`;
      card.dataset.groupIndex = String(groupIndex);

      const checkLabel = document.createElement('label');
      checkLabel.className = 'qc-check';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = group.included;
      cb.setAttribute('aria-label', `Include group ${groupIndex + 1}`);
      cb.addEventListener('change', () => {
        group.included = cb.checked;
        renderQueueCompressModal();
        body.querySelector(`[data-group-index="${groupIndex}"] .qc-check input`)?.focus({ preventScroll: true });
      });
      checkLabel.append(cb);

      const main = document.createElement('div');
      main.className = 'qc-main';
      const head = document.createElement('div');
      head.className = 'qc-head';
      const titleInput = document.createElement('input');
      titleInput.type = 'text';
      titleInput.className = 'qc-title-input';
      titleInput.value = group.title || '';
      titleInput.maxLength = 80;
      titleInput.placeholder = 'Name this bundle';
      titleInput.setAttribute('aria-label', 'Bundle title');
      titleInput.addEventListener('input', () => { group.title = titleInput.value; });
      const option = optionFor(group.modelId) || MODEL_OPTIONS[0];
      const modelBadge = document.createElement('span');
      modelBadge.className = 'model-pill';
      modelBadge.dataset.brand = brandOf(option);
      modelBadge.innerHTML = `${iconFor(brandOf(option))}<span class="model-pill-label">${escapeHtml(option.shortLabel || option.label)}</span>`;
      head.append(titleInput, modelBadge);
      main.append(head);

      const nums = (group.indices || []).map((idx) => idx + 1);
      const meta = document.createElement('p');
      meta.className = 'qc-meta';
      meta.textContent = [nums.length ? `Prompts ${nums.join(', ')}` : '', group.reason || ''].filter(Boolean).join(' · ');
      if (meta.textContent) main.append(meta);
      for (const text of group.warnings || []) {
        const flag = document.createElement('p');
        flag.className = 'qc-flag';
        flag.innerHTML = QC_WARN_SVG;
        const span = document.createElement('span');
        span.textContent = text;
        flag.append(span);
        main.append(flag);
      }

      const textarea = document.createElement('textarea');
      textarea.className = 'qc-textarea';
      textarea.value = group.text || '';
      textarea.rows = Math.min(12, Math.max(5, (group.text || '').split('\n').length + 1));
      textarea.setAttribute('aria-label', `Combined prompt for ${group.title || `group ${groupIndex + 1}`}`);
      const charCount = document.createElement('span');
      charCount.className = 'qc-count';
      const updateChars = () => {
        const files = group.attachments?.length || 0;
        charCount.textContent = `${(group.text || '').length.toLocaleString()} characters${files ? ` · ${files} attachment${files === 1 ? '' : 's'}` : ''}`;
      };
      updateChars();
      textarea.addEventListener('input', () => {
        group.text = textarea.value;
        updateChars();
      });
      const compare = document.createElement('div');
      compare.className = 'qc-compare';
      const mergeIcon = document.createElement('span');
      mergeIcon.className = 'qc-merge-icon';
      mergeIcon.innerHTML = QUEUE_ICONS.combine;
      mergeIcon.setAttribute('aria-hidden', 'true');
      const result = document.createElement('div');
      result.className = 'qc-result';
      const after = document.createElement('p');
      after.className = 'qc-column-label';
      after.textContent = 'After · combined prompt';
      result.append(after, textarea);

      const tightenBtn = document.createElement('button');
      tightenBtn.type = 'button';
      tightenBtn.className = 'qc-link-btn qc-tighten-btn';
      if (group.tightening) {
        tightenBtn.disabled = true;
        tightenBtn.innerHTML = `${QUEUE_ICONS.sparkle}<span>Tightening…</span>`;
      } else if (group.tightened) {
        tightenBtn.innerHTML = `${QUEUE_ICONS.split}<span>Revert to verbatim</span>`;
        tightenBtn.title = 'Restore the exact verbatim combined checklist';
        tightenBtn.addEventListener('click', () => {
          group.text = group.originalText;
          group.tightened = false;
          renderQueueCompressModal();
        });
      } else {
        tightenBtn.innerHTML = `${QUEUE_ICONS.sparkle}<span>Tighten wording</span>`;
        tightenBtn.title = 'Optional LLM pass to deduplicate phrasing while keeping every item and detail';
        tightenBtn.addEventListener('click', () => {
          group.tightening = true;
          renderQueueCompressModal();
          vscode.postMessage({
            type: 'tightenQueueBundle',
            chatId: currentChatId,
            requestId: state.requestId,
            groupIndex,
            sourceIds: group.sourceIds,
            text: group.text,
          });
        });
      }
      const fieldFoot = document.createElement('div');
      fieldFoot.className = 'qc-field-foot';
      fieldFoot.append(charCount, tightenBtn);
      result.append(fieldFoot);

      const details = document.createElement('details');
      details.className = 'qc-sources';
      const sum = document.createElement('summary');
      details.open = group.sourcesOpen !== false;
      details.addEventListener('toggle', () => { if (details.isConnected) group.sourcesOpen = details.open; });
      sum.textContent = `Before · ${(group.sources || []).length} original prompts`;
      details.append(sum);
      const srcList = document.createElement('ol');
      srcList.className = 'qc-source-list';
      (group.sources || []).forEach((src, i) => {
        const li = document.createElement('li');
        li.style.setProperty('--qc-i', String(Math.min(i, 5)));
        const num = document.createElement('span');
        num.className = 'qc-source-num';
        num.textContent = String((group.indices?.[i] ?? i) + 1);
        const pre = document.createElement('span');
        pre.className = 'qc-source-text';
        pre.textContent = src.text || '';
        li.append(num, pre);
        if (src.attachments?.length) {
          const att = document.createElement('span');
          att.className = 'qc-source-files';
          att.textContent = src.attachments.map((f) => cleanQueueFileName(f)).join(', ');
          li.append(att);
        }
        srcList.append(li);
      });
      details.append(srcList);
      compare.append(details, mergeIcon, result);
      main.append(compare);
      card.append(checkLabel, main);
      list.append(card);
    });
    scroll.append(list);

    const mergedIds = new Set(activeGroups.flatMap(group => group.sourceIds));
    const unchanged = (state.queue || []).filter(turn => !mergedIds.has(turn.id));
    if (unchanged.length) {
      const details = document.createElement('details');
      details.className = 'qc-sources qc-skipped-hint';
      const summary = document.createElement('summary');
      summary.textContent = `Unchanged in both views · ${unchanged.length} prompt${unchanged.length === 1 ? '' : 's'}`;
      const items = document.createElement('ol');
      items.className = 'qc-source-list';
      for (const turn of unchanged) {
        const row = document.createElement('li');
        const index = document.createElement('span');
        index.className = 'qc-source-num';
        index.textContent = String(turn.index + 1);
        const text = document.createElement('span');
        text.className = 'qc-source-text';
        text.textContent = turn.text;
        row.append(index, text);
        items.append(row);
      }
      details.append(summary, items);
      scroll.append(details);
    }

    const foot = document.createElement('footer');
    foot.className = 'qc-footer';
    const hint = document.createElement('span');
    hint.className = 'qc-footer-hint';
    hint.textContent = 'Split a bundle back apart any time, or press Ctrl+Z.';
    const actions = document.createElement('div');
    actions.className = 'qc-footer-actions';
    const applyBtn = document.createElement('button');
    applyBtn.type = 'button';
    applyBtn.className = 'qc-apply-btn';
    applyBtn.disabled = state.applying || !activeGroups.length;
    const mergedCount = activeGroups.reduce((n, g) => n + (g.sources || []).length, 0);
    applyBtn.textContent = state.applying
      ? 'Combining…'
      : activeGroups.length ? `Combine ${mergedCount} into ${activeGroups.length}` : 'Combine';
    applyBtn.addEventListener('click', () => {
      if (state.applying || !activeGroups.length) return;
      state.applying = true;
      renderQueueCompressModal();
      vscode.postMessage({
        type: 'applyQueueCombine',
        chatId: currentChatId,
        requestId: state.requestId,
        by: state.mode,
        groups: activeGroups.map((g) => ({
          sourceIds: g.sourceIds,
          title: g.title,
          text: g.text,
        })),
      });
    });
    actions.append(textBtn('Cancel', closeSheet), applyBtn);
    foot.append(hint, actions);
    body.append(foot);
    scroll.scrollTop = scrollTop;
  }
  // A queued turn's attachments in right-packed frequency order (left -> right, ending beside Model):
  //   Other attachments -> Replies -> Skills -> Photos -> [Model (rightmost)]
  // Packed tightly to the right with no empty spacer columns so the prompt text keeps the full available width.
  function queuedFilesBadge(files, quotes = [], skills = []) {
    const badge = document.createElement('span');
    badge.className = 'turn-queue-files';
    const tips = [];
    const addPart = (iconHtml, countNum, singular, plural, tip, cls = '') => {
      const part = document.createElement('span');
      part.className = `turn-queue-attach-part${cls ? ` ${cls}` : ''}`;
      const icon = document.createElement('span');
      icon.className = 'turn-queue-files-icon';
      icon.innerHTML = iconHtml;
      const count = document.createElement('span');
      count.className = 'turn-queue-files-count';
      const word = document.createElement('span');
      word.className = 'turn-queue-files-word';
      word.textContent = countNum === 1 ? ` ${singular}` : ` ${plural}`;
      count.append(String(countNum), word);
      part.append(icon, count);
      if (tip) { part.title = tip; tips.push(tip); }
      badge.append(part);
    };
    const photoFiles = files.filter((file) => file.mime?.startsWith('image/'));
    const otherFiles = files.filter((file) => !file.mime?.startsWith('image/'));
    // 1. Any other attachments (leftmost)
    if (otherFiles.length) {
      addPart(
        queueSvg('<path d="M10.5 4.5 5.8 9.2a1.4 1.4 0 0 0 2 2l5-5a2.8 2.8 0 0 0-4-4l-5 5a4.2 4.2 0 0 0 6 6l4.2-4.2"/>'),
        otherFiles.length,
        'file',
        'files',
        otherFiles.map((file) => file.name).join('\n'),
        'is-other',
      );
    }
    // 2. Replies
    if (quotes.length) {
      const allAudio = quotes.every((q) => q.kind === 'audio');
      const allCad = quotes.every((q) => q.kind === 'cad');
      const iconHtml = allAudio ? QUOTE_KIND_META.audio.icon : allCad ? QUOTE_KIND_META.cad.icon : REPLY_ICON;
      const [sing, plur] = allAudio ? ['clip', 'clips'] : allCad ? ['CAD', 'CAD'] : ['reply', 'replies'];
      const tip = quotes.map((q) => (q.source ? `${q.source}: ` : '') + q.text.replace(/\s+/g, ' ').slice(0, 120)).join('\n');
      addPart(iconHtml, quotes.length, sing, plur, tip, 'is-quote');
    }
    // 3. Skills
    if (skills.length) addPart(PLUS_ICONS.skill, skills.length, 'skill', 'skills', skills.join('\n'), 'is-skill');
    // 4. Photos (directly left of Model)
    if (photoFiles.length) {
      addPart(
        queueSvg('<rect x="2" y="3" width="12" height="10" rx="2"/><circle cx="10.4" cy="6" r="1.1"/><path d="m2.5 12 3.5-3.5 2.5 2.5 2-2 3 3"/>'),
        photoFiles.length,
        'photo',
        'photos',
        photoFiles.map((file) => file.name).join('\n'),
        'is-photo',
      );
    }
    badge.title = tips.join('\n');
    return badge;
  }

  // This chat's scheduled prompts (the scheduler holds them; the chat shows them where the queue is).
  const scheduledHere = () => activeTasks().filter((task) => task.status === 'pending' && task.chatId && task.chatId === currentChatId);
  function renderQueueMark(row, scheduled) {
    const entry = row.queueEntry;
    const clock = scheduled && (fireTimeOf(entry) > Date.now() || resetWaiting(entry));
    if (row.queueClock === clock) return;
    row.queueClock = clock;
    // A row that is still waiting wears a clock before its time.
    const when = row.querySelector('.turn-queue-when');
    if (!when) return;
    const icon = when.querySelector('.turn-queue-clock');
    if (clock && !icon) when.insertAdjacentHTML('afterbegin', CLOCK_SVG.replace('<svg ', '<svg class="turn-queue-clock" '));
    else if (!clock && icon) icon.remove();
  }
  let queuePreviewAnchor = null;
  let queuePreviewTimer;
  const queuePreview = document.createElement('div');
  queuePreview.id = 'queued-prompt-preview';
  queuePreview.className = 'queue-prompt-preview';
  queuePreview.setAttribute('role', 'tooltip');
  queuePreview.hidden = true;
  document.body.append(queuePreview);
  function closeQueuePreview() {
    clearTimeout(queuePreviewTimer);
    queuePreviewAnchor?.removeAttribute('aria-describedby');
    queuePreviewAnchor = null;
    queuePreview.hidden = true;
    queuePreview.replaceChildren();
  }
  function showQueuePreview(anchor, row, scheduled) {
    closeQueuePreview();
    queuePreviewTimer = setTimeout(() => {
      if (!anchor.isConnected || queueStrip.classList.contains('is-sorting')) return;
      const entry = row.queueEntry;
      const { skills, quotes, body } = extractLeadingQuotes((scheduled ? entry.prompt : entry.text) || '', { attachmentsOnly: true });
      const files = entry.files || (scheduled ? (entry.attachments || []).map(file => ({ name: file.name, mime: file.mimeType })) : []);
      if (!body.trim() && !files.length && !skills.length && !quotes.length) return;
      const content = document.createElement('div');
      content.className = 'queue-preview-body tv-md';
      content.append(buildMessageBody(body));
      // Keep linked labels and code readable without exposing workspace or external actions from a tooltip.
      for (const link of content.querySelectorAll('a, [role="link"]')) link.replaceWith(...link.childNodes);
      for (const file of content.querySelectorAll('button.file-badge')) {
        const code = document.createElement('code');
        code.textContent = file.dataset.path + (file.dataset.line ? `:${file.dataset.line}` : '');
        file.replaceWith(code);
      }
      for (const control of content.querySelectorAll('button, input, img, video, audio')) control.remove();
      if (files.length || skills.length || quotes.length) {
        const strip = document.createElement('div');
        strip.className = 'attachment-strip queue-preview-attachments';
        strip.append(
          ...files.map(file => attachmentChip({ ...file }, undefined, { passive: true })),
          ...skills.map(name => skillChip(name, false)),
          ...quotes.map(quote => replyQuoteChip(quote, { withThumbnail: false })),
        );
        queuePreview.append(strip);
      }
      if (body.trim()) queuePreview.append(content);
      const bounds = anchor.getBoundingClientRect();
      queuePreview.style.left = `${Math.max(8, Math.min(bounds.left, innerWidth - Math.min(440, innerWidth - 16) - 8))}px`;
      queuePreview.hidden = false;
      const above = bounds.top - 8, below = innerHeight - bounds.bottom - 8;
      const placeAbove = above >= below;
      queuePreview.style.maxHeight = `${Math.min(280, Math.max(0, (placeAbove ? above : below) - 8))}px`;
      queuePreview.style.top = `${placeAbove ? above - queuePreview.offsetHeight : bounds.bottom + 8}px`;
      queuePreviewAnchor = anchor;
      anchor.setAttribute('aria-describedby', queuePreview.id);
    }, document.activeElement === anchor ? 0 : 320);
  }
  queuePreview.addEventListener('pointerenter', () => clearTimeout(queuePreviewTimer));
  queuePreview.addEventListener('pointerleave', closeQueuePreview);
  window.addEventListener('resize', closeQueuePreview);
  queueStrip.addEventListener('scroll', closeQueuePreview, true);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !queuePreview.hidden) closeQueuePreview();
  }, true);
  function queueSearchLine(line, matchIndex) {
    // Keep a late match near the start. The grid decides how much text fits after it.
    if (matchIndex <= 28) return line;
    const wordStart = line.indexOf(' ', matchIndex - 28);
    const start = wordStart >= 0 && wordStart < matchIndex ? wordStart + 1 : matchIndex;
    return '…' + line.slice(start);
  }
  function queuePromptExcerpt(text) {
    return String(text).replace(/^\s*```[^\n]*$/gm, '').replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+)/gm, '')
      .replace(/[`*]/g, '').replace(/\s+/g, ' ').trim();
  }

  function queueRow(entry, scheduled, row) {
    if (!row) {
      row = document.createElement('div');
      row.className = 'turn-queue-item' + (REDUCED_MOTION.matches ? '' : ' is-entering') + (scheduled ? ' is-scheduled' : '');
      row.dataset.queueKey = (scheduled ? 'scheduled:' : 'turn:') + entry.id;
      if (scheduled) row.dataset.taskId = entry.id; else row.dataset.id = entry.id;
      row.addEventListener('animationend', event => { if (event.target === row && event.animationName === 'msg-in') row.classList.remove('is-entering'); });
      row.addEventListener('pointerdown', event => { closeQueuePreview(); startQueueDrag(event, row); });
      row.addEventListener('dblclick', event => {
        if (event.button !== 0 || event.target.closest('button, a, input, textarea, [role="button"]')) return;
        event.preventDefault();
        editQueueRow(row);
      });
      // Position number in the order the prompts go out.
      const mark = document.createElement('span');
      mark.className = 'turn-queue-rank';
      const num = document.createElement('span'); num.className = 'turn-queue-num';
      mark.append(num);
      // The current model is also the way to change it: click the pill, pick another model in the composer's menu.
      const pill = document.createElement('span');
      pill.className = 'model-pill is-changeable';
      pill.setAttribute('role', 'button'); pill.tabIndex = 0; pill.setAttribute('aria-label', 'Change model');
      const changeModel = (at = null) => {
        const rect = pill.getBoundingClientRect();
        const turns = queuedTurnsFor(row);
        openQueueModelPicker(turns, at?.x ?? rect.left, at?.y ?? rect.bottom + 4, rect);
      };
      const sendNow = () => {
        if (scheduled) vscode.postMessage({ type: 'dispatchNowWithAutoRoute', taskId: row.queueEntry.id });
        else queueAction('steerQueuedTurn', { id: row.queueEntry.id });
      };
      pill.addEventListener('click', (event) => { event.stopPropagation(); changeModel(); });
      pill.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); changeModel(); } });
      const text = document.createElement('span');
      text.className = 'turn-queue-text';
      text.tabIndex = 0;
      text.addEventListener('pointerenter', event => { if (event.pointerType !== 'touch') showQueuePreview(text, row, scheduled); });
      text.addEventListener('click', event => { if (event.pointerType === 'touch') showQueuePreview(text, row, scheduled); });
      text.addEventListener('pointerleave', () => {
        if (document.activeElement === text) return;
        clearTimeout(queuePreviewTimer);
        queuePreviewTimer = setTimeout(closeQueuePreview, 140);
      });
      text.addEventListener('focus', () => showQueuePreview(text, row, scheduled));
      text.addEventListener('blur', closeQueuePreview);
      text.addEventListener('keydown', event => {
        if (event.altKey && !event.ctrlKey && !event.metaKey && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
          event.preventDefault();
          moveQueueRow(row, event.key === 'ArrowDown' ? 1 : -1);
        } else if (event.key === ' ' && !event.altKey) {
          event.preventDefault();
          handleQueueModifierClick({ ctrlKey: true, shiftKey: event.shiftKey }, row);
        } else if (!event.altKey && !event.ctrlKey && !event.metaKey) {
          const prompts = visibleControls(queueStrip, '.turn-queue-text');
          if (navigateControls(event, prompts) && event.shiftKey && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
            if (!lastSelectedQueueKey) lastSelectedQueueKey = row.dataset.queueKey;
            handleQueueModifierClick({ shiftKey: true }, document.activeElement.closest('.turn-queue-item'));
          }
        }
        if (event.key === 'Enter') { event.preventDefault(); closeQueuePreview(); editQueueRow(row); }
        if (queuePreviewAnchor === text && ['PageDown', 'PageUp'].includes(event.key)) {
          event.preventDefault();
          queuePreview.scrollTop += queuePreview.clientHeight * (event.key === 'PageDown' ? 1 : -1);
        }
      });
      const button = (icon, label, title, cls, onClick) => {
        const btn = document.createElement('button');
        btn.type = 'button'; btn.className = 'turn-queue-btn ' + cls; btn.innerHTML = icon; btn.title = title;
        if (label) btn.append(label); else btn.setAttribute('aria-label', title);
        btn.addEventListener('click', onClick);
        return btn;
      };
      row.append(mark, pill, text);
      const controls = document.createElement('span'); controls.className = 'turn-queue-controls';
      const actions = document.createElement('span'); actions.className = 'turn-queue-actions';
      const sendBtn = button(QUEUE_ICONS.send, '', scheduled ? 'Send this now instead of waiting' : 'Send this now', 'is-primary is-icon', sendNow);
      const more = button('<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3" cy="8" r="1.25"/><circle cx="8" cy="8" r="1.25"/><circle cx="13" cy="8" r="1.25"/></svg>', '', 'Prompt actions', 'is-more is-icon', () => contextAtControl(more));
      more.setAttribute('aria-haspopup', 'menu');
      actions.append(more, sendBtn);
      if (scheduled) {
        const when = document.createElement('span'); when.className = 'turn-queue-when'; when.innerHTML = '<span class="turn-queue-when-text"></span>';
        controls.append(when, actions);
      } else {
        controls.append(actions);
      }
      row.append(controls);
      row.querySelector('.is-primary').setAttribute('aria-label', 'Send Now'); // the title explains the state; the name stays put
      const MODEL_MENU_ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.2 9.5 6.5 13.8 8 9.5 9.5 8 13.8 6.5 9.5 2.2 8 6.5 6.5Z"/></svg>';
      row.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        event.stopPropagation();
        closeQueuePreview();
        const rows = [...queueStrip.querySelectorAll('.turn-queue-item:not(.turn-queue-skeleton)')];
        const idx = rows.indexOf(row);
        const titleAction = action => queueAction('nameQueuedPrompt', {
          id: row.queueEntry.id, scheduled, action,
          text: scheduled ? row.queueEntry.prompt : row.queueEntry.text,
          label: row._queueBaseText,
        });
        const menuItems = [];
        if (!scheduled && row.queueEntry.combined?.sources?.length >= 2) {
          menuItems.push({
            icon: QUEUE_ICONS.split,
            text: `Split back into ${row.queueEntry.combined.sources.length} prompts`,
            action: 'splitCombined',
            run: () => queueAction('splitCombinedTurn', { id: row.queueEntry.id }),
          });
        }
        if (selectedQueueKeys.size >= 2 && selectedQueueKeys.has(row.dataset.queueKey)) {
          const count = selectedQueueKeys.size;
          const ids = selectedQueuedIds();
          if (ids.length >= 2) {
            const check = clientCombineCheck(ids);
            menuItems.push({
              icon: QUEUE_ICONS.combine, text: `Combine ${count} prompts…`, action: 'combine',
              disabled: !check.ok, title: check.reason, run: () => openQueueCompressManual(ids),
            });
          }
          menuItems.push({
            icon: MODEL_MENU_ICON, text: `Change model for ${count} prompts…`, action: 'changeModelSelected',
            run: () => openQueueModelPicker(queuedTurnsFor(row), event.clientX, event.clientY),
          });
          menuItems.push({ icon: QUEUE_ICONS.up, text: `Move ${count} to top`, action: 'moveSelectedTop', run: moveSelectedToTop });
          if (ids.length === count) menuItems.push({
            icon: QUEUE_ICONS.remove, text: `Delete ${count} selected`, action: 'deleteSelected', danger: true, run: deleteSelectedQueueRows,
          });
        }
        menuItems.push(
          { icon: QUEUE_ICONS.up, text: 'Move up', action: 'moveUp', disabled: idx <= 0, run: () => moveQueueRow(row, -1) },
          { icon: QUEUE_ICONS.down, text: 'Move down', action: 'moveDown', disabled: idx < 0 || idx >= rows.length - 1, run: () => moveQueueRow(row, 1) },
          { icon: QUEUE_ICONS.edit, text: 'Edit', action: 'edit', run: () => editQueueRow(row) },
          { icon: QUEUE_ICONS.remove, text: 'Delete', action: 'delete', danger: true, run: () => deleteQueueRow(row, scheduled) },
          { icon: QUEUE_ICONS.send, text: 'Send', action: 'send', run: sendNow },
          { icon: COPY_ICON, text: 'Copy', action: 'copy', run: () => { void copyToClipboard(String((scheduled ? row.queueEntry.prompt : row.queueEntry.text) || ''), 'prompt'); } },
          { icon: MODEL_MENU_ICON, text: 'Change model', action: 'changeModel', run: () => changeModel({ x: event.clientX, y: event.clientY }) },
        );
        menuItems.push(
          { icon: QUEUE_ICONS.edit, text: 'Rename prompt…', action: 'renameTitle', run: () => titleAction('rename') },
          { icon: MODEL_MENU_ICON, text: 'Generate title with AI', action: 'generateTitle', title: 'Send up to 1,500 characters to your configured chat provider', run: () => titleAction('generate') },
        );
        menuItems.push({ icon: '', text: selectedQueueKeys.has(row.dataset.queueKey) ? 'Deselect prompt' : 'Select prompt',
          action: 'selectPrompt', run: () => handleQueueModifierClick({ ctrlKey: true }, row) });
        if (row.queueEntry.promptTitle) menuItems.push({ icon: QUEUE_ICONS.edit, text: 'Reset title', action: 'resetTitle', run: () => titleAction('reset') });
        const bulkModel = menuItems.some(item => item.action === 'changeModelSelected');
        showContextMenu(event.clientX, event.clientY, 'Queued prompt actions', bulkModel ? menuItems.filter(item => item.action !== 'changeModel') : menuItems, row);
      });
    }
    // Keep controls mounted; their handlers always read the latest host snapshot.
    row.queueEntry = entry;
    renderQueueMark(row, scheduled);
    const option = optionFor(entry.modelId) || (scheduled && MODEL_OPTIONS.find(candidate => candidate.agent === entry.model)) || MODEL_OPTIONS[0];
    const brand = brandOf(option), label = option.shortLabel || option.label, fullLabel = option.label || label;
    const modelKey = JSON.stringify([brand, label, fullLabel]);
    if (row.queueModelKey !== modelKey) {
      const pill = row.querySelector('.model-pill');
      pill.dataset.brand = brand; pill.innerHTML = iconFor(brand);
      const labelEl = document.createElement('span'); labelEl.className = 'model-pill-label'; labelEl.textContent = label; // its own element, so a narrow row can drop it
      pill.append(labelEl);
      pill.title = fullLabel;
      row.queueModelKey = modelKey;
    }
    const text = row.querySelector('.turn-queue-text');
    const prompt = (scheduled ? entry.prompt : entry.text) || '';
    const parsedPrompt = extractLeadingQuotes(prompt);
    const combinedSources = !scheduled && entry.combined?.sources?.length >= 2 ? entry.combined.sources : null;
    // A combined row shows what it is about (its title, else the first prompt), never the assembled checklist boilerplate.
    const shownPrompt = entry.promptTitle || (combinedSources && entry.combined.title)
      || queuePromptExcerpt(combinedSources?.[0]?.text || parsedPrompt.body.trim() || parsedPrompt.quotes[0]?.text || prompt)
      || (entry.files?.length || entry.attachments?.length ? 'Attached files' : 'Queued prompt');
    row._queueBaseText = shownPrompt;
    if (!queueSearchOpen || !queueSearchQuery.trim()) {
      if (text.childElementCount > 0 || text.textContent !== shownPrompt) {
        text.textContent = shownPrompt;
        row.queueTextRenderKey = '';
      }
    }
    if (queuePreviewAnchor === text && row.queuePreviewText !== prompt) closeQueuePreview();
    row.queuePreviewText = prompt;
    const combinedCount = !scheduled && entry.combined?.sources?.length >= 2 ? entry.combined.sources.length : 0;
    const combinedKey = combinedCount ? `${combinedCount}:${entry.combined.title || ''}` : '';
    if (row.queueCombinedKey !== combinedKey) {
      row.querySelector('.turn-queue-combined-badge')?.remove();
      if (combinedCount) {
        const badge = document.createElement('button');
        badge.type = 'button';
        badge.className = 'turn-queue-combined-badge';
        badge.innerHTML = `${QUEUE_ICONS.combine}<span>${combinedCount} prompts</span>`;
        badge.title = `Combined from ${combinedCount} prompts. Click to split them back.`;
        badge.setAttribute('aria-label', `${combinedCount} prompts combined. Open menu to split them back`);
        // The tag always stays: a click opens the row menu, whose first entry splits the bundle back into its originals.
        badge.addEventListener('click', (event) => {
          event.stopPropagation();
          const box = badge.getBoundingClientRect();
          row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: box.left, clientY: box.bottom + 4 }));
        });
        row.insertBefore(badge, row.querySelector(':scope > .turn-queue-files, :scope > .turn-queue-controls'));
      }
      row.queueCombinedKey = combinedKey;
    }
    const files = entry.files || (scheduled ? (entry.attachments || []).map(file => ({ name: file.name, mime: file.mimeType })) : []);
    const quotes = parsedPrompt.quotes;
    const filesKey = JSON.stringify([files, parsedPrompt.skills, quotes.map((q) => [q.kind, q.source, q.text])]);
    if (row.queueFilesKey !== filesKey) {
      row.querySelector('.turn-queue-files')?.remove();
      if (files.length || quotes.length || parsedPrompt.skills.length) row.insertBefore(queuedFilesBadge(files, quotes, parsedPrompt.skills), row.querySelector(':scope > .turn-queue-controls'));
      row.queueFilesKey = filesKey;
    }
    if (scheduled) {
      const value = scheduledLabel(entry);
      setWhenLabel(row, value);
    } else {
      const steer = row.querySelector('.is-primary');
      const title = busy ? 'Interrupt the running turn and send this now' : 'Send this now';
      if (steer.title !== title) steer.title = title;
    }
    const sendButton = row.querySelector('.is-primary');
    sendButton.disabled = scheduled ? resetWaiting(entry) : queuedTurnBlocked(entry);
    return row;
  }

  function queueSkeletonRow(index) {
    const row = document.createElement('div');
    row.className = 'turn-queue-item turn-queue-skeleton';
    row.dataset.queueKey = `skel:${index}`;
    row.setAttribute('aria-hidden', 'true');
    const pill = document.createElement('i'); pill.className = 'turn-queue-skel-pill skeleton';
    const text = document.createElement('i'); text.className = 'turn-queue-skel-text skeleton';
    text.style.maxWidth = `${[62, 48, 56][index % 3]}%`;
    const actions = document.createElement('span'); actions.className = 'turn-queue-skel-actions';
    const btn = document.createElement('i'); btn.className = 'turn-queue-skel-btn skeleton';
    const edit = document.createElement('i'); edit.className = 'turn-queue-skel-icon skeleton';
    const del = document.createElement('i'); del.className = 'turn-queue-skel-icon skeleton';
    actions.append(btn, edit, del);
    row.append(pill, text, actions);
    return row;
  }

  const QUEUE_VISIBLE_LIMIT = 7;
  const QUEUE_CHAT_ROOM = 260; // px of window kept for the chat and the composer when the queue is pulled to full height
  // A height the user dragged the strip's top edge to is kept in the host (every window, every session). Without one the strip
  // grows with the queue up to QUEUE_VISIBLE_LIMIT rows; with one it is the strip's cap, whatever the row count.
  let queueUserHeight = cleanQueueHeight(window.QUEUE_HEIGHT);
  function cleanQueueHeight(value) {
    const px = Math.round(Number(value));
    return Number.isFinite(px) && px >= 40 && px <= 4000 ? px : null;
  }
  // Smallest: the first prompt fully visible under the header. Largest: every prompt visible, but never taller than the
  // window leaves room for (the CSS keeps the same ceiling, so a saved height cannot crowd the chat out on a small window).
  function queueHeightBounds() {
    const first = queueStrip.querySelector('.turn-queue-item:not(.turn-queue-skeleton)');
    if (!first || queueStrip.hidden) return null;
    const strip = queueStrip.getBoundingClientRect();
    const padBottom = parseFloat(getComputedStyle(queueStrip).paddingBottom) || 6;
    const min = Math.ceil(first.getBoundingClientRect().bottom - strip.top + queueStrip.scrollTop + padBottom);
    const max = Math.max(min, Math.min(queueStrip.scrollHeight, window.innerHeight - QUEUE_CHAT_ROOM));
    return { min, max };
  }
  function updateQueueMaxHeight() {
    queueStrip.classList.toggle('has-user-height', queueUserHeight !== null);
    if (queueUserHeight !== null) {
      queueStrip.style.setProperty('--queue-max-h', `${queueUserHeight}px`);
      return;
    }
    const rows = queueStrip.querySelectorAll('.turn-queue-item');
    const head = queueStrip.querySelector('.turn-queue-head');
    if (rows.length <= QUEUE_VISIBLE_LIMIT || !head) {
      queueStrip.style.removeProperty('--queue-max-h');
      return;
    }
    const padTop = parseFloat(getComputedStyle(queueStrip).paddingTop) || 6;
    const cap = Math.floor(rows[QUEUE_VISIBLE_LIMIT].offsetTop - head.offsetTop + padTop);
    if (cap > 0) queueStrip.style.setProperty('--queue-max-h', `${cap}px`);
  }

  // ---------- Drag the strip's top edge: up until every prompt shows, down to one prompt ----------
  const queueGrip = document.createElement('div');
  queueGrip.className = 'queue-grip';
  queueGrip.hidden = true;
  queueGrip.tabIndex = 0;
  queueGrip.setAttribute('role', 'separator');
  queueGrip.setAttribute('aria-orientation', 'horizontal');
  queueGrip.setAttribute('aria-label', 'Queue height');
  queueGrip.title = 'Drag to resize the queue. Double-click to reset.';
  queueStrip.after(queueGrip);
  const queueDock = queueStrip.parentElement;
  function setQueueHeight(px, { save = false } = {}) {
    const bounds = queueHeightBounds();
    queueUserHeight = px === null ? null : bounds ? Math.round(Math.min(bounds.max, Math.max(bounds.min, px))) : cleanQueueHeight(px);
    if (bounds && queueUserHeight !== null) {
      queueGrip.setAttribute('aria-valuemin', String(bounds.min));
      queueGrip.setAttribute('aria-valuemax', String(bounds.max));
      queueGrip.setAttribute('aria-valuenow', String(queueUserHeight));
    }
    updateQueueMaxHeight();
    if (save) vscode.postMessage({ type: 'setQueueHeight', height: queueUserHeight });
  }
  queueGrip.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    const bounds = queueHeightBounds();
    if (!bounds) return;
    event.preventDefault();
    queueGrip.setPointerCapture(event.pointerId);
    queueStrip.getAnimations().forEach((animation) => animation.cancel());
    queueDock.classList.add('is-queue-resizing');
    const startY = event.clientY, startHeight = queueStrip.getBoundingClientRect().height;
    const move = (e) => setQueueHeight(startHeight + startY - e.clientY);
    const end = () => {
      queueGrip.removeEventListener('pointermove', move);
      queueGrip.removeEventListener('pointerup', end);
      queueGrip.removeEventListener('pointercancel', end);
      queueDock.classList.remove('is-queue-resizing');
      setQueueHeight(queueUserHeight ?? startHeight, { save: true });
    };
    queueGrip.addEventListener('pointermove', move);
    queueGrip.addEventListener('pointerup', end);
    queueGrip.addEventListener('pointercancel', end);
  });
  queueGrip.addEventListener('dblclick', () => setQueueHeight(null, { save: true }));
  queueGrip.addEventListener('keydown', (event) => {
    const bounds = queueHeightBounds();
    if (!bounds) return;
    const now = queueUserHeight ?? Math.round(queueStrip.getBoundingClientRect().height);
    const next = { ArrowUp: now + 32, ArrowDown: now - 32, Home: bounds.min, End: bounds.max }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    setQueueHeight(next, { save: true });
  });
  function receiveQueueHeight(raw) {
    if (queueDock.classList.contains('is-queue-resizing')) return; // this window is the one dragging
    queueUserHeight = cleanQueueHeight(raw);
    updateQueueMaxHeight();
  }

  // The strip is part of the dock, and the dock's height moves the transcript's bottom edge. Showing, growing or emptying the queue
  // must therefore move that edge a little each frame, never all at once: the strip's height is tweened from what it was to what it
  // now is (a row that appears or goes also fades and slides), so the dock, the glass behind it and the pinned transcript tail follow
  // frame by frame. A queue that empties leaves a copy of itself behind to shrink away, since the live strip is already hidden.
  const DOCK_EASE = 'cubic-bezier(0.3, 0.7, 0.2, 1)'; // 13 to 15px per frame at the start and the middle of a 94px move; no jolt on the first frame
  const stripHeight = () => (queueStrip.hidden ? 0 : queueStrip.getBoundingClientRect().height);
  function glideQueueStrip(before, ghost) {
    queueStrip.getAnimations().forEach((animation) => animation.cancel());
    const after = stripHeight();
    if (REDUCED_MOTION.matches || Math.abs(after - before) < 1) { ghost?.remove(); return; }
    const gap = 6; // the compose row's gap: a strip that is not there takes none of it either
    const closed = { height: '0px', paddingTop: '0px', paddingBottom: '0px', marginTop: `-${gap}px`, opacity: 0, transform: 'translateY(10px)', overflow: 'hidden' };
    const open = (height) => ({ height: `${height}px`, paddingTop: '', paddingBottom: '', marginTop: '0px', opacity: 1, transform: 'none', overflow: 'hidden' });
    const timing = { duration: 300, easing: DOCK_EASE };
    if (after === 0) { // emptied: the copy shrinks away
      if (!ghost) return;
      ghost.animate([open(before), closed], timing).finished.then(() => ghost.remove(), () => ghost.remove());
      return;
    }
    const frames = [before ? open(before) : closed, open(after)];
    queueStrip.animate(frames, timing);
  }
  function renderTurnQueue() {
    if (queueStrip.dataset.chatId === (currentChatId || '') && queueStrip.querySelector('.is-dragging')) return;
    const before = stripHeight();
    const ghost = before > 0 && !REDUCED_MOTION.matches ? queueStrip.cloneNode(true) : null;
    const chatBefore = queueStrip.dataset.chatId;
    renderTurnQueueNow();
    if (ghost && queueStrip.hidden && queueStrip.dataset.chatId === chatBefore) {
      ghost.className = 'queue-ghost island-bud'; // not .turn-queue-strip: the live strip stays the only one of those
      ghost.removeAttribute('id'); ghost.removeAttribute('aria-label'); ghost.setAttribute('aria-hidden', 'true'); ghost.inert = true; ghost.hidden = false;
      queueStrip.after(ghost);
    }
    glideQueueStrip(before, ghost && ghost.isConnected ? ghost : null);
  }

  function renderTurnQueueNow() {
    if (queuePreviewAnchor && !queuePreviewAnchor.isConnected) closeQueuePreview();
    if (queueStrip.dataset.chatId === (currentChatId || '') && queueStrip.querySelector('.is-dragging')) return; // reconcile pending snapshots on pointer release
    const scheduled = isChatSwitching ? [] : scheduledHere();
    const queued = isChatSwitching ? [] : turnQueue;
    const loading = loadingQueueCount();
    const hidden = !(queued.length || scheduled.length || loading);
    if (queueStrip.hidden !== hidden) queueStrip.hidden = hidden;
    if (queueGrip.hidden !== hidden) queueGrip.hidden = hidden;
    if (queueStrip.dataset.chatId !== (currentChatId || '') || hidden) {
      if (queueMenuRow) closeImageMenu?.();
      queueStrip.classList.remove('is-sorting', 'is-searching');
      queueSearchOpen = false;
      queueSearchQuery = '';
      queueSearchCurrentKey = '';
      selectedQueueKeys.clear();
      lastSelectedQueueKey = null;
      if (queueStrip.childElementCount) queueStrip.replaceChildren();
      queueStrip.dataset.chatId = currentChatId || '';
    }
    queueStrip.classList.toggle('is-loading', loading > 0);
    if (loading > 0) queueStrip.setAttribute('aria-busy', 'true');
    else queueStrip.removeAttribute('aria-busy');
    if (schedulerQueueLoaded && !isChatSwitching) persistQueueHint(scheduled.length + queued.length);
    if (hidden) return;
    let head = queueStrip.querySelector('.turn-queue-head');
    if (!head) {
      head = document.createElement('div');
      head.className = 'turn-queue-head';
      const title = document.createElement('span');
      const selectBar = document.createElement('div');
      selectBar.className = 'turn-queue-select-bar';
      selectBar.hidden = true;
      const combineBtn = document.createElement('button');
      combineBtn.type = 'button';
      combineBtn.className = 'turn-queue-btn is-primary qc-combine-btn';
      combineBtn.addEventListener('click', () => openQueueCompressManual(selectedQueuedIds()));
      const moveBtn = document.createElement('button');
      moveBtn.type = 'button';
      moveBtn.className = 'turn-queue-btn qc-move-selection-btn';
      moveBtn.addEventListener('click', moveSelectedToTop);
      const clearSelBtn = document.createElement('button');
      clearSelBtn.type = 'button';
      clearSelBtn.className = 'turn-queue-btn is-icon qc-clear-sel-btn';
      clearSelBtn.innerHTML = QUEUE_ICONS.close;
      clearSelBtn.title = 'Clear selection (Esc)';
      clearSelBtn.setAttribute('aria-label', 'Clear selection');
      clearSelBtn.addEventListener('click', () => clearQueueSelection());
      selectBar.append(moveBtn, combineBtn, clearSelBtn);
      const compactBtn = document.createElement('button');
      compactBtn.type = 'button';
      compactBtn.className = 'turn-queue-btn is-icon queue-compact-btn';
      compactBtn.innerHTML = QUEUE_ICONS.combine;
      compactBtn.title = 'Group similar prompts · pauses the queue so you can undo';
      compactBtn.setAttribute('aria-label', 'Group similar prompts');
      compactBtn.addEventListener('click', () => openQueueCompressAuto());
      const undoGrouping = document.createElement('button');
      undoGrouping.type = 'button';
      undoGrouping.className = 'turn-queue-btn queue-group-undo';
      undoGrouping.textContent = 'Undo';
      undoGrouping.title = 'Restore the original prompts (Ctrl+Z)';
      undoGrouping.setAttribute('aria-label', 'Undo prompt grouping');
      undoGrouping.addEventListener('click', () => undoDeletedQueuePrompt({ grouping: true }));
      const searchBtn = document.createElement('button');
      searchBtn.type = 'button';
      searchBtn.className = 'turn-queue-btn is-icon queue-search-btn';
      searchBtn.innerHTML = QUEUE_ICONS.search;
      searchBtn.title = 'Search queued prompts';
      searchBtn.setAttribute('aria-label', 'Search queued prompts');
      searchBtn.setAttribute('aria-expanded', 'false');
      searchBtn.addEventListener('click', () => setQueueSearchOpen(!queueSearchOpen));
      const transport = document.createElement('button');
      transport.type = 'button'; transport.className = 'turn-queue-btn is-icon queue-transport';
      transport.addEventListener('click', () => {
        queuePaused = !queuePaused;
        queueAction('pauseTurnQueue', { paused: queuePaused });
        renderTurnQueue();
        renderComposerState();
        transport.focus({ preventScroll: true });
      });
      const searchBar = document.createElement('div');
      searchBar.className = 'turn-queue-search';
      searchBar.setAttribute('role', 'search');
      searchBar.hidden = !queueSearchOpen;
      searchBar.innerHTML = `
        <span class="turn-queue-search-icon" aria-hidden="true">${QUEUE_ICONS.search}</span>
        <input class="turn-queue-search-input" type="text" placeholder="Search prompts, files, images…" aria-label="Search queued prompts" maxlength="200" spellcheck="false" autocomplete="off">
        <span class="turn-queue-search-count" aria-live="polite"></span>
        <button class="turn-queue-btn is-icon turn-queue-search-nav" type="button" data-qfind="prev" title="Previous match (Shift+Enter)" aria-label="Previous match" disabled>${QUEUE_ICONS.up}</button>
        <button class="turn-queue-btn is-icon turn-queue-search-nav" type="button" data-qfind="next" title="Next match (Enter)" aria-label="Next match" disabled>${QUEUE_ICONS.down}</button>
        <button class="turn-queue-btn is-icon turn-queue-search-close" type="button" data-qfind="close" title="Close search (Esc)" aria-label="Close search">${QUEUE_ICONS.close}</button>`;
      const searchInput = searchBar.querySelector('.turn-queue-search-input');
      searchInput.addEventListener('input', () => {
        queueSearchQuery = searchInput.value;
        queueSearchCurrentKey = '';
        renderQueueSearchHighlights({ scrollCurrent: true });
      });
      searchInput.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          setQueueSearchOpen(false);
        } else if (event.key === 'Enter') {
          event.preventDefault();
          event.stopPropagation();
          stepQueueSearch(event.shiftKey ? -1 : 1);
        } else if (event.key === 'ArrowDown') {
          event.preventDefault();
          stepQueueSearch(1);
        } else if (event.key === 'ArrowUp') {
          event.preventDefault();
          stepQueueSearch(-1);
        }
      });
      searchBar.addEventListener('focusout', (event) => {
        if (!queueSearchQuery && !searchBar.contains(event.relatedTarget)) setTimeout(() => { if (!queueSearchQuery && !searchBar.contains(document.activeElement)) setQueueSearchOpen(false, { focus: false }); }, 0);
      });
      searchBar.querySelector('[data-qfind="prev"]').addEventListener('click', () => stepQueueSearch(-1));
      searchBar.querySelector('[data-qfind="next"]').addEventListener('click', () => stepQueueSearch(1));
      searchBar.querySelector('[data-qfind="close"]').addEventListener('click', () => setQueueSearchOpen(false));
      // The pill sits where the search button was: opening swaps one for the other, in the header's free space.
      head.append(title, selectBar, undoGrouping, compactBtn, searchBar, searchBtn, transport);
      queueStrip.append(head);
    }
    const title = head.querySelector(':scope > span'), label = turnQueueTitle();
    if (title.textContent !== label) title.textContent = label;
    const compactBtn = head.querySelector('.queue-compact-btn');
    const searchBtn = head.querySelector('.queue-search-btn');
    const transport = head.querySelector('.queue-transport');
    const showTransport = queued.length > 0 || scheduled.length > 0;
    const lastGrouping = deletedQueueStack.findLast(item => item.kind === 'combineBatch' && item.chatId === currentChatId);
    const undoVisible = queuePaused && lastGrouping?.afterIds.length > 0 && lastGrouping.afterIds.every(id => queued.some(turn => turn.id === id));
    head.querySelector('.queue-group-undo').hidden = !undoVisible;
    const showCompact = !undoVisible && queued.filter(t => !t.editing).length >= 2;
    if (compactBtn && compactBtn.hidden !== !showCompact) compactBtn.hidden = !showCompact;
    if (transport.hidden !== !showTransport) transport.hidden = !showTransport;
    if (searchBtn && searchBtn.hidden !== (!showTransport || queueSearchOpen)) searchBtn.hidden = !showTransport || queueSearchOpen;
    if (!showTransport && queueSearchOpen) setQueueSearchOpen(false, { focus: false });
    if (transport.dataset.paused !== String(queuePaused)) {
      transport.dataset.paused = String(queuePaused);
      transport.innerHTML = queuePaused ? QUEUE_ICONS.play : QUEUE_ICONS.pause;
      transport.title = queuePaused ? 'Resume queue' : 'Pause queued and scheduled prompts';
      transport.setAttribute('aria-label', queuePaused ? 'Resume queue' : 'Pause queue');
    }
    // Scheduled and queued prompts share a stable list, with distinct ID namespaces.
    const existing = new Map([...queueStrip.querySelectorAll('.turn-queue-item')].map(row => [row.dataset.queueKey, row]));
    const skeletons = loading > 0 ? Array.from({ length: loading }, (_, i) => [null, 'skel', i]) : [];
    // One list. Prompts the user never placed keep the default (scheduled first, then queued) after the ones they did.
    // Ranked by id alone: a scheduled prompt that comes due moves into the chat's queue under the same id and keeps its place.
    const rank = new Map(queueOrder.map((key, i) => [key.slice(key.indexOf(':') + 1), i]));
    const keyed = [
      ...scheduled.filter(task => task.id !== editingQueue?.taskId).map(task => [task, 'scheduled']),
      ...queued.filter(turn => editingQueue?.taskId || turn.id !== editingQueue?.turn.id).map(turn => [turn, 'turn']),
    ].sort((a, b) => (rank.get(a[0].id) ?? 1e9) - (rank.get(b[0].id) ?? 1e9));
    const desired = [...skeletons, ...keyed];
    desired.forEach(([entry, kind, skelIndex], index) => {
      const key = kind === 'skel' ? `skel:${skelIndex}` : `${kind}:${entry.id}`;
      const row = kind === 'skel' ? (existing.get(key) || queueSkeletonRow(skelIndex)) : queueRow(entry, kind === 'scheduled', existing.get(key));
      existing.delete(key);
      const before = queueStrip.children[index + 1] || null;
      if (before !== row) {
        if (row.parentElement === queueStrip) row.classList.remove('is-entering');
        queueStrip.insertBefore(row, before);
      }
    });
    for (const row of existing.values()) row.remove();
    if (queueMenuRow && !queueMenuRow.isConnected) closeImageMenu?.();
    if (!queueStrip.querySelector('.turn-queue-item.is-dragging')) {
      const placed = [...queueStrip.querySelectorAll('.turn-queue-item:not(.turn-queue-skeleton)')];
      placed.forEach((item, i) => {
        const label = `#${i + 1}`, num = item.querySelector('.turn-queue-num');
        if (num.textContent !== label) num.textContent = label;
      });
    }
    syncQueueSelectionUi();
    renderQueueSearchHighlights();
    updateQueueMaxHeight();
  }

  async function sendPrompt({ steer = false } = {}) {
    if (waitingToSend) return;
    const pending = attachments.filter(file => file.pending).map(file => pendingAttachments.get(file.requestId)?.done).filter(Boolean);
    for (const drop of pendingUriDrops.values()) if (drop.chatId === currentChatId) pending.push(drop.done);
    if (pending.length) {
      const intent = { chatId: currentChatId, text: promptInput.value, editingQueue, pending };
      waitingToSend = intent;
      promptInput.readOnly = true;
      let ok = true, canceled;
      try {
        while (pending.length && waitingToSend === intent) {
          const results = await Promise.all(pending.splice(0));
          if (results.some(result => !result)) ok = false;
        }
      }
      finally {
        canceled = waitingToSend !== intent;
        if (!canceled) { waitingToSend = null; promptInput.readOnly = false; }
      }
      if (canceled || !ok || intent.chatId !== currentChatId || intent.editingQueue !== editingQueue || intent.text !== promptInput.value) return;
      return sendPrompt({ steer });
    }
    if (polishing) return; // the draft is being rewritten; sending now would send the old text
    if (composerEl.classList.contains('is-voice')) return; // dictating: finish or cancel it first
    consumeSkillShortcut(true);
    let text = promptInput.value.trim();
    if (editingQueue && !steer) { finishQueueEdit({ schedule: scheduleArmed, submit: true }); return; }
    if (!text && !selectedSkills.length) return;
    if (replyQuotes.length && !/^\/(undo|verify|architect|loop|worktree|remote-control|rc|plan|review|hooks|memory|init|agent|tasks|trust)(\s|$)/i.test(text)) {
      text = formatQuotedPrompt(replyQuotes, text);
      replyQuotes = [];
      renderReplyQuotes();
    }
    // /undo is Clanker's own: the host asks, then puts the last turn's file changes back.
    if (/^\/undo\s*$/i.test(text)) {
      vscode.postMessage({ type: 'undoTurn' });
      promptInput.value = '';
      closeSlashMenu(); autoGrow(); renderComposerState();
      return;
    }
    // /verify toggles Auto-Verify; /verify npm test pins that command and turns it on; /verify off clears it.
    const verify = /^\/verify(?:\s+([\s\S]+))?$/i.exec(text);
    if (verify) {
      const command = (verify[1] || '').trim();
      if (!command) setAutoVerify(!autoVerify);
      else if (/^(off|none|auto)$/i.test(command)) { vscode.postMessage({ type: 'setVerifyCommand', command: '' }); setAutoVerify(true); }
      else { vscode.postMessage({ type: 'setVerifyCommand', command }); setAutoVerify(true); }
      promptInput.value = '';
      closeSlashMenu(); autoGrow(); renderComposerState();
      return;
    }
    const planCmd = /^\/plan(?:\s+([\s\S]*))?$/i.exec(text);
    if (planCmd) {
      const arg = (planCmd[1] || '').trim();
      if (!arg || /^(on|off|toggle)$/i.test(arg)) {
        setPlanMode(!arg || /^toggle$/i.test(arg) ? !planMode : /^on$/i.test(arg));
        showToast(planMode ? 'Plan Mode ON — read-only planning before edits.' : 'Plan Mode OFF.');
        promptInput.value = '';
        closeSlashMenu(); autoGrow(); renderComposerState();
        return;
      }
      setPlanMode(true);
      text = arg;
    }
    const panelSlash = /^\/(review|hooks|memory|init|agent|tasks|trust)(?:\s+([\s\S]*))?$/i.exec(text);
    if (panelSlash) {
      const cmd = panelSlash[1].toLowerCase();
      const args = panelSlash[2] || '';
      const msg = { type: `${cmd}Command`, args };
      if (cmd === 'review') msg.modelId = pendingModelId || activeModelId;
      vscode.postMessage(msg);
      promptInput.value = '';
      closeSlashMenu(); autoGrow(); renderComposerState();
      return;
    }
    // /architect <task>: a planning model, then a building one (models: aiChatPanel.architectModel / editorModel).
    const architect = /^\/architect(?:\s+([\s\S]+))?$/i.exec(text);
    if (architect && !architect[1]) { appendNotice('Give /architect a task: "/architect move the header links into a menu".'); return; }
    const pipeline = Boolean(architect);
    if (pipeline) text = architect[1].trim();
    // /loop 5m <prompt> repeats a prompt in this chat; /loop stop ends it (host: ChatWindowHost.loopCommand, lib/loop-command.js).
    const loop = /^\/loop(?:\s+([\s\S]*))?$/i.exec(text);
    if (loop) {
      vscode.postMessage({ type: 'loopCommand', args: loop[1] || '', modelId: pendingModelId || activeModelId });
      promptInput.value = '';
      closeSlashMenu(); autoGrow(); renderComposerState();
      return;
    }
    // /worktree new|status|diff|open|remove: this chat's own git worktree (host: ChatWindowHost.worktreeCommand, lib/chat-worktree.js).
    const worktree = /^\/worktree(?:\s+([\s\S]*))?$/i.exec(text);
    if (worktree) {
      vscode.postMessage({ type: 'worktreeCommand', args: worktree[1] || '' });
      promptInput.value = '';
      closeSlashMenu(); autoGrow(); renderComposerState();
      return;
    }
    // A panel command, not a turn: hands this chat's Claude session to the phone (see extension.js).
    if (/^\/(remote-control|rc)(\s|$)/i.test(text)) {
      vscode.postMessage({ type: 'remoteControl' });
      promptInput.value = '';
      closeSlashMenu(); autoGrow(); renderComposerState();
      return;
    }
    text = withSkillLines(text, selectedSkills);
    const promptTitle = draftQueueTitle(text);
    selectedSkills = [];
    flushVoiceDraft();
    const turn = { id: crypto.randomUUID(), text, promptTitle, modelId: pendingModelId || activeModelId, attachments: attachments.map((attachment) => attachment.path), files: attachments.slice(), verify: autoVerify, pipeline, planMode };
    if (editingQueue) {
      dropQueueEdit();
      if (!scheduleArmed) { scheduleChoice = null; scheduleTimer.clear(); if (!composerDraft) refreshScheduleDefault(); }
    }
    if (scheduleArmed) {
      schedulePrompt(text, null, promptTitle);
      scheduleChoice = null;
      scheduleTimer.clear(); // the pick was for this prompt; the next one starts from the default again
      refreshScheduleDefault(); // stays on while the model is out of usage, so the next prompt queues too
    } else if (pendingRevertSendFirst && !busy) {
      pendingRevertSendFirst = false;
      steerTurn(turn);
    } else if ((busy || turnQueue.length || hasScheduledPending()) && !steer) {
      turnQueue.push(turn);
      queueAction('queueTurn', { turn });
      renderTurnQueue();
    } else {
      pendingRevertSendFirst = false;
      steerTurn(turn);
    }
    namedDraft = null;
    attachments = [];
    renderAttachments();
    mentioned.clear();
    renderMentions();
    const typedHeight = promptInput.offsetHeight;
    promptInput.value = '';
    if (composerDraft) {
      promptInput.value = composerDraft.text;
      attachments = composerDraft.files;
      selectedSkills = composerDraft.skills || [];
      replyQuotes = composerDraft.quotes ? composerDraft.quotes.slice() : [];
      selectModel(composerDraft.modelId);
      composerDraft = null;
      renderReplyQuotes({ syncEdit: false });
      renderAttachments();
    }
    closeSlashMenu();
    autoGrow();
    renderComposerState();
    // The box that held the sent text settles back to one line instead of snapping: the dock's top edge follows it down.
    animateComposerHeight(typedHeight);
  }

  sendBtn.addEventListener('click', () => sendPrompt());
  stopBtn.addEventListener('click', () => { stopTurn(); promptInput.focus(); });
  scheduleBtn.addEventListener('click', renderComposerState);
  promptInput.addEventListener('input', renderComposerState);
  promptInput.addEventListener('input', event => saveQueueEdit(false, { dropId: event.detail?.dropId }));

  let lastEscAt = 0;
  function triggerCheckpointRewind() {
    const groups = [...transcriptEl.querySelectorAll('[data-user-index]')];
    const latest = groups.pop();
    if (!latest) return false;
    const index = Number(latest.dataset.userIndex);
    if (!Number.isFinite(index)) return false;
    vscode.postMessage({ type: 'revertToMessage', index });
    return true;
  }
  function backgroundActiveShell() {
    const running = [...transcriptEl.querySelectorAll('.tool-card.tool-shell.is-running')].pop();
    if (!running) return false;
    const info = toolInfo.get(running);
    if (!info?.command) return false;
    vscode.postMessage({ type: 'backgroundShellTool', command: info.command, toolId: running.dataset.toolId || '' });
    return true;
  }

  promptInput.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !promptInput.value && !busy && !document.querySelector('.island-menu.is-open, .fs-modal:not([hidden])')) {
      const now = Date.now();
      if (now - lastEscAt <= 450) {
        lastEscAt = 0;
        if (triggerCheckpointRewind()) event.preventDefault();
        return;
      }
      lastEscAt = now;
      return;
    }
    if (event.key === 'Backspace' && !promptInput.value && replyQuotes.length) {
      event.preventDefault();
      replyQuotes.pop();
      renderReplyQuotes();
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      sendPrompt({ steer: event.ctrlKey || event.metaKey });
    }
  });
  window.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'b') {
      if (backgroundActiveShell()) event.preventDefault();
    }
  });

  // A click on the mic of a chat that is not recording, while another chat is, only moves the dictation here. The pointerdown
  // already made this window the target (windowActive), and the host's answer can land before the click does, so the click
  // must not read it as "recording, so stop". It is decided on pointerdown, from what this window knew before the press.
  let micMoveOnly = false;
  micBtn.addEventListener('pointerdown', () => { micMoveOnly = micElsewhere === 'recording'; });
  micBtn.addEventListener('click', () => {
    if (micMoveOnly || micElsewhere) { micMoveOnly = false; return; } // moved here, or another chat is transcribing: nothing to start or stop
    warmMicCue(); // a click is the gesture that lets the start cue play the instant the microphone is live
    if (!micBtn.classList.contains('recording')) applyMicState({ state: 'starting' }); // answer now; the host confirms a moment later
    vscode.postMessage({ type: 'micToggle' });
  });

  // Polish sits beside the mic: the typed draft goes through dictation's cleanup and comes back
  // structured. It replaces the text through the editing stack, so Ctrl+Z brings the original back.
  let polishRequest = 0;
  let polishing = false;
  function setPolishing(on) {
    polishing = on;
    promptInput.readOnly = on;
    polishBtn.disabled = on || !promptInput.value.trim();
    micWrap.classList.toggle('is-polishing', on);
    composerEl.classList.toggle('is-polishing', on);
    voiceOverlay.hidden = false;
    if (!on && (micBtn.classList.contains('recording') || micBtn.classList.contains('is-busy'))) return; // a recording took over the composer meanwhile
    composerEl.classList.toggle('is-voice', on);
    composerEl.classList.toggle('is-voice-processing', on);
    syncVoiceStatus();
    if (!on) setTimeout(parkVoiceOverlay, 280);
    renderComposerState();
  }
  function parkVoiceOverlay() {
    if (composerEl.classList.contains('is-voice')) return;
    voiceOverlay.hidden = true;
    delete voiceOverlay.dataset.row;
  }
  // The live row: reserved under existing text while dictation runs. The overlay is pinned to the exact spot where the new
  // text will start (--row-top), so the ghost lines stand where the words will appear, even after the box has grown.
  function animateComposerHeight(from) {
    const to = promptInput.offsetHeight;
    if (REDUCED_MOTION.matches || from === to) return;
    promptInput.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration: 380, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' });
  }
  function openVoiceRow() {
    if (voiceRowOpen || !promptInput.value.trim()) return;
    const from = promptInput.offsetHeight;
    voiceRowOpen = true;
    composerEl.classList.add('has-voice-row');
    syncComposerShape();
    promptInput.scrollTop = promptInput.scrollHeight;
    voiceOverlay.dataset.row = '1';
    voiceOverlay.style.setProperty('--row-top', `${Math.max(0, promptInput.scrollHeight - VOICE_ROW - promptInput.scrollTop)}px`);
    animateComposerHeight(from);
  }
  function closeVoiceRow(animate = true) {
    clearTimeout(voiceRowTimer);
    if (!voiceRowOpen) return;
    const from = promptInput.offsetHeight;
    voiceRowOpen = false;
    composerEl.classList.remove('has-voice-row');
    syncComposerShape();
    if (animate) animateComposerHeight(from);
  }
  let voiceRowTimer;
  /**
   * New text wipes in from `keep` px down (the end of what was already written) while the old text stays put: a soft edge
   * travels top to bottom through a mask, so the words appear line by line where the ghost lines stood.
   */
  function revealFrom(keep) {
    if (REDUCED_MOTION.matches || !promptInput.animate) return;
    const start = Math.max(0, keep - promptInput.scrollTop);
    const distance = promptInput.clientHeight - start;
    if (distance <= 0) return;
    promptInput.style.setProperty('--keep', `${start}px`);
    promptInput.classList.add('is-revealing');
    const done = () => { promptInput.classList.remove('is-revealing'); promptInput.style.removeProperty('--keep'); };
    const wipe = promptInput.animate([{ '--wipe': '0px' }, { '--wipe': `${distance}px` }], { duration: Math.min(1100, 380 + distance * 3.2), easing: 'cubic-bezier(0.33, 1, 0.68, 1)' });
    wipe.onfinish = done; wipe.oncancel = done;
  }
  polishBtn.addEventListener('click', () => {
    const text = promptInput.value;
    if (polishing || !text.trim()) return;
    setPolishing(true);
    polishSource = { text: composedPromptText(), chatId: currentChatId, editingQueue };
    vscode.postMessage({ type: 'polishPrompt', text, requestId: ++polishRequest });
  });
  let polishSource;
  function applyPolished(text) {
    resetVoiceCorrections(); lastVoiceDraft = null;
    const from = promptInput.offsetHeight;
    promptInput.focus();
    promptInput.select();
    // Polish's rewrite is not a user correction; the polished text becomes what later fixes are measured against.
    voiceInserting = true;
    if (!document.execCommand('insertText', false, text)) promptInput.value = text; // execCommand keeps the native undo stack
    voiceInserting = false;
    voiceSource = text;
    autoGrow(); renderComposerState();
    promptInput.setSelectionRange(promptInput.value.length, promptInput.value.length);
    animateComposerHeight(from);
    revealFrom(0); // the rewritten draft wipes in from the top
  }
  // Esc drops the recording without transcribing it.
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !composerEl.classList.contains('is-voice') || composerEl.classList.contains('is-voice-processing') || composerEl.classList.contains('is-voice-starting')) return;
    event.preventDefault();
    vscode.postMessage({ type: 'micCancel' });
  });

  // ---------- P17-ZA: live mic meter in the composer ----------
  // One symmetric voice meter: thin bars swell from the centre with the speaker's level and a soft ripple travels
  // outward; in silence they rest as an even row of dots. The edge fade is a CSS mask. The mic button's ring follows
  // the same level (--mic-level). Stop squeezes the bars into a shimmer beam while Whisper runs; the draft then
  // fades in where the beam was. Silence only stops recording when explicitly enabled (VOICE_SILENCE_MS).
  const WAVE_BARS = 31;
  const voiceOverlay = document.createElement('div');
  voiceOverlay.id = 'composerVoiceOverlay'; voiceOverlay.className = 'voice-overlay'; voiceOverlay.hidden = true;
  const voiceStatus = document.createElement('span');
  voiceStatus.className = 'voice-status';
  voiceStatus.setAttribute('role', 'status');
  const waveBars = Array.from({ length: WAVE_BARS }, () => {
    const bar = document.createElement('span');
    bar.className = 'waveform-bar';
    bar.setAttribute('aria-hidden', 'true');
    return bar;
  });
  voiceOverlay.append(...waveBars, voiceStatus);
  composerEl.appendChild(voiceOverlay);
  const WAVE_MIN = 3; // px: a resting dot
  const WAVE_MAX = 34; // px: fits inside the 40px voice row
  const WAVE_DASH = 6; // px: a closed-shutter dash while the microphone opens (the bar lying on its side)
  const WAVE_TURN_MS = 180; // one bar's quarter turn, from horizontal to upright
  const WAVE_STAGGER_MS = 90; // the turn travels gently from the centre to the edges
  const WAVE_HANDOVER_MS = WAVE_TURN_MS + WAVE_STAGGER_MS; // closed dashes -> live meter
  const VOICE_SPEECH = 0.12; // a level above this is speech, not room noise
  const VOICE_MIN_SPEECH_MS = 300; // a cough does not arm the auto-stop
  let micLevel = 0; // latest level, 0..1
  let micLevelAt = 0;
  let waveLevel = 0; // fast syllable envelope
  let waveCalm = 0; // slower envelope for the mic and composer rim
  let waveFrame = 0;
  let waveRunning = false;
  let waveLiveAt = 0; // when the microphone went live; 0 while it is still opening
  let speechMs = 0; // speech heard so far in this recording
  let lastSpeechAt = 0;
  let lastVolumeAt = 0;
  let voiceStopSent = false; // the auto-stop fires once per recording
  let voiceHold = false; // started by the hold-to-talk hotkey: no auto-stop, the release ends it
  let lastVoiceDraft = null; // Original spelling and the surrounding text that anchors the replacement.
  // Text dictation or Polish wrote into this draft. Only words from it can be learned; typed or pasted words never are.
  let voiceSource = '';
  let voiceEditTimer;
  let voiceEditRequest = 0;
  let voiceEditSnapshot = null;
  const dismissedVoiceTerms = new Set();
  const voiceDictionaryTimers = new Map();
  const VOICE_DICTIONARY_CANCEL_MS = 10000;
  let voiceDictionaryVisibilityAt = performance.now();
  document.addEventListener('visibilitychange', () => { voiceDictionaryVisibilityAt = performance.now(); });
  const voiceDictionaryBud = document.createElement('div');
  voiceDictionaryBud.className = 'voice-dictionary-bud island-bud';
  voiceDictionaryBud.hidden = true;
  voiceDictionaryBud.setAttribute('aria-live', 'polite');
  composerEl.before(voiceDictionaryBud);
  // keepRows: only drop the pending edit check. Notices already counting down keep their clock, so typing or sending never
  // restarts a cancel window; a full reset (chat switch, polish, cleared prompt) clears them.
  function resetVoiceCorrections(keepRows = false) {
    clearTimeout(voiceEditTimer);
    voiceEditRequest++;
    voiceEditSnapshot = null;
    if (keepRows) return;
    for (const timer of voiceDictionaryTimers.values()) clearInterval(timer);
    voiceDictionaryTimers.clear();
    voiceDictionaryBud.replaceChildren();
    voiceDictionaryBud.hidden = true;
  }
  function checkVoiceCorrections() {
    clearTimeout(voiceEditTimer);
    const edited = promptInput.value;
    if (!lastVoiceDraft?.ready || !edited.trim()) return;
    // Text outside the dictated region (before prefix or after suffix) is excluded from learning.
    if (!edited.startsWith(lastVoiceDraft.prefix)) return;
    const suffix = lastVoiceDraft.suffix || '';
    if (suffix && !edited.endsWith(suffix)) return;
    const editedEnd = suffix ? edited.length - suffix.length : edited.length;
    if (editedEnd < lastVoiceDraft.prefix.length) return;
    resetVoiceCorrections(true);
    voiceEditSnapshot = { original: lastVoiceDraft.original, edited: edited.slice(lastVoiceDraft.prefix.length, editedEnd), source: voiceSource };
    vscode.postMessage({ type: 'voiceDraftEdited', ...voiceEditSnapshot, requestId: ++voiceEditRequest });
  }
  function showVoiceCorrections(terms) {
    const existing = new Map([...voiceDictionaryBud.children].map(row => [row.dataset.term, row]));
    // A row whose word is no longer suggested goes away unless it is already saving or showing an error.
    for (const [term, row] of existing) {
      if (terms.includes(term) || row.dataset.state !== 'pending') continue;
      clearInterval(voiceDictionaryTimers.get(term)); voiceDictionaryTimers.delete(term);
      row.remove(); existing.delete(term);
    }
    for (const term of terms.filter(term => !dismissedVoiceTerms.has(term) && !existing.has(term))) {
      const row = document.createElement('div'); row.className = 'voice-dictionary-row';
      const label = document.createElement('span'); label.textContent = `Adding “${term}” to dictionary`;
      label.className = 'voice-dictionary-label';
      const countdown = document.createElement('span'); countdown.className = 'voice-dictionary-countdown'; countdown.textContent = '10s';
      countdown.setAttribute('aria-live', 'off');
      const retry = document.createElement('button'); retry.type = 'button'; retry.className = 'voice-dictionary-retry'; retry.textContent = 'Retry'; retry.hidden = true;
      const confirm = document.createElement('button'); confirm.type = 'button'; confirm.className = 'voice-dictionary-confirm';
      confirm.setAttribute('aria-label', `Add ${term} to voice dictionary now`);
      confirm.title = 'Add to dictionary now';
      confirm.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.2 8.4l3.1 3.1 6.5-6.8"/></svg>';
      const dismiss = document.createElement('button'); dismiss.type = 'button'; dismiss.className = 'voice-dictionary-cancel';
      dismiss.setAttribute('aria-label', `Cancel adding ${term} to voice dictionary`);
      dismiss.title = 'Cancel dictionary addition';
      dismiss.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4h10M6 4V2h4v2M4 4l.7 9h6.6l.7-9M6.5 6.5v4M9.5 6.5v4"/></svg>';
      const snapshot = { ...voiceEditSnapshot, requestId: voiceEditRequest };
      // Pointing at or focusing the notice holds the countdown so there is time to decide; leaving lets it run on and save.
      let hovered = false, focused = false;
      const hold = () => { row.toggleAttribute('data-held', hovered || focused); };
      row.addEventListener('pointerenter', () => { hovered = true; hold(); });
      row.addEventListener('pointerleave', () => { hovered = false; hold(); });
      row.addEventListener('focusin', () => { focused = true; hold(); });
      row.addEventListener('focusout', () => { focused = false; hold(); });
      function saveNow() {
        if (row.dataset.state !== 'pending') return;
        clearInterval(voiceDictionaryTimers.get(term)); voiceDictionaryTimers.delete(term);
        row.dataset.state = 'saving'; row.style.setProperty('--dictionary-remaining', '0');
        label.textContent = `Saving “${term}” to dictionary…`;
        countdown.textContent = ''; confirm.disabled = true; dismiss.disabled = true;
        vscode.postMessage({ type: 'voiceDictionarySave', ...snapshot, term });
      }
      function startCountdown() {
        let remaining = VOICE_DICTIONARY_CANCEL_MS;
        let lastTick = performance.now();
        retry.hidden = true; confirm.hidden = false; confirm.disabled = false; dismiss.disabled = false;
        countdown.textContent = '10s';
        label.textContent = `Adding “${term}” to dictionary`;
        row.style.setProperty('--dictionary-remaining', '1');
        row.dataset.state = 'pending';
        const timer = setInterval(() => {
          const now = performance.now();
          // Give the user ten seconds on screen; hidden windows and a held notice do not consume the cancel window.
          if (!document.hidden && !row.hasAttribute('data-held')) remaining -= now - Math.max(lastTick, voiceDictionaryVisibilityAt);
          lastTick = now;
          countdown.textContent = row.hasAttribute('data-held') ? 'Paused' : `${Math.max(0, Math.ceil(remaining / 1000))}s`;
          row.style.setProperty('--dictionary-remaining', String(Math.max(0, remaining / VOICE_DICTIONARY_CANCEL_MS)));
          if (remaining > 0) return;
          saveNow();
        }, 100);
        voiceDictionaryTimers.set(term, timer);
      }
      retry.addEventListener('click', startCountdown);
      confirm.addEventListener('click', saveNow);
      dismiss.addEventListener('click', () => {
        clearInterval(voiceDictionaryTimers.get(term)); voiceDictionaryTimers.delete(term);
        dismissedVoiceTerms.add(term); row.remove(); voiceDictionaryBud.hidden = !voiceDictionaryBud.childElementCount;
        showToast(`Dictionary addition cancelled: ${term}`);
      });
      row.dataset.term = term;
      row.append(label, countdown, retry, confirm, dismiss); voiceDictionaryBud.append(row);
      startCountdown();
    }
    voiceDictionaryBud.hidden = !voiceDictionaryBud.childElementCount;
  }
  // Driven at native display refresh (60/120/144 Hz) using compositor-only transform/opacity writes (no layout reflow).
  // Real voice energy enters at the centre bar and ripples symmetrically outward; in silence every bar rests flat.
  const WAVE_LEVEL_STEPS = 40; // --mic-level moves in 1/40 steps; a finer change is not visible
  const WAVE_HALF = (WAVE_BARS - 1) / 2;
  const WAVE_STEP_MS = 24; // about 0.36 s from centre to edge
  const WAVE_CALM_TAU = 80;
  const waveHistory = new Float32Array(WAVE_HALF + 3);
  const waveDrawn = new Array(WAVE_BARS).fill(''); // what each bar was last given, so an unchanged bar is not touched
  let waveLastAt = 0;
  let waveShiftAcc = 0;
  let waveLevelDrawn = -1;
  let voiceSignalTimer;
  function syncVoiceStatus() {
    const classes = composerEl.classList;
    const visible = REDUCED_MOTION.matches && classes.contains('is-voice');
    voiceOverlay.classList.toggle('has-voice-status', visible);
    const label = !visible ? ''
      : classes.contains('is-polishing') ? 'Polishing…'
        : classes.contains('is-voice-processing') ? 'Transcribing…'
          : classes.contains('is-voice-starting') ? 'Opening microphone…' : 'Listening…';
    voiceStatus.textContent = label;
    if (label !== 'Listening…') {
      clearTimeout(voiceSignalTimer);
      voiceStatus.removeAttribute('data-signal');
    }
  }

  REDUCED_MOTION.addEventListener('change', () => {
    syncVoiceStatus();
    if (REDUCED_MOTION.matches) {
      cancelAnimationFrame(waveFrame);
      waveRunning = false;
      waveBars.forEach(bar => { bar.style.opacity = ''; bar.style.transform = ''; });
      waveDrawn.fill('');
      waveLevelDrawn = -1;
      micBtn.style.removeProperty('--mic-level');
      composerEl.style.removeProperty('--mic-level');
    } else if (!waveRunning && !voiceOverlay.hidden && (micBtn.classList.contains('recording') || micBtn.classList.contains('is-starting'))) {
      waveRunning = true;
      waveLastAt = 0;
      waveFrame = requestAnimationFrame(waveStep);
    }
  });
  function waveStep(now) {
    waveFrame = requestAnimationFrame(waveStep);
    const dt = waveLastAt ? Math.min(50, Math.max(1, now - waveLastAt)) : 16.67;
    waveLastAt = now;
    const target = now - micLevelAt < 140 ? micLevel : 0;
    const tau = target > waveLevel ? 22 : 92;
    waveLevel += (target - waveLevel) * (1 - Math.exp(-dt / tau));
    waveCalm += (waveLevel - waveCalm) * (1 - Math.exp(-dt / WAVE_CALM_TAU));
    if (waveLevel < 0.003 && waveCalm < 0.003 && target === 0) { waveLevel = 0; waveCalm = 0; }
    waveShiftAcc += dt / WAVE_STEP_MS;
    const steps = Math.min(waveHistory.length, Math.floor(waveShiftAcc));
    if (steps > 0) {
      waveShiftAcc -= steps;
      for (let k = waveHistory.length - 1; k >= steps; k--) waveHistory[k] = waveHistory[k - steps];
      for (let k = 0; k < steps; k++) waveHistory[k] = waveLevel;
    } else {
      waveHistory[0] = waveLevel;
    }
    const frac = waveShiftAcc;
    const t = now / 1000;
    const mid = WAVE_HALF;
    // Loading: the bars lie on their side as one flat dashed line, a shut shutter, and a soft glint travels along it. It is
    // deliberately not a wave: nothing is being heard yet. When the microphone is live (the same moment as the start cue)
    // every dash turns a quarter turn into an upright bar, centre first, like louvres opening, and the meter takes over.
    const live = waveLiveAt ? now - waveLiveAt : -1;
    const glint = ((t * 0.42) % 1.8) - 0.4; // slow, calm shimmer while opening the mic
    const sampleAt = (idx) => {
      if (idx <= 0) return waveLevel;
      const clamped = Math.min(waveHistory.length - 1, idx);
      return waveHistory[clamped] * (1 - frac) + waveHistory[clamped - 1] * frac;
    };
    for (let i = 0; i < WAVE_BARS; i++) {
      const d = Math.abs(i - mid); // 0 at the centre, WAVE_HALF at the edges
      const x = d / mid;
      // Broad Gaussian bell envelope so the centre and mid-bars breathe expressively while tapering softly toward the edges.
      const env = 0.26 + 0.74 * Math.exp(-((x * 1.28) ** 2));
      // Light 3-tap spatial smoothing preserves syllable crests and valleys while keeping the travelling ripple liquid.
      const raw = d === 0
        ? waveLevel * 0.88 + sampleAt(1) * 0.12
        : sampleAt(d - 1) * 0.14 + sampleAt(d) * 0.72 + sampleAt(d + 1) * 0.14;
      const p = live < 0 ? 0 : Math.min(1, Math.max(0, (live - x * WAVE_STAGGER_MS) / WAVE_TURN_MS));
      const ease = (v) => 1 - (1 - v) ** 3; // ease-out: the shutter glides open, then settles
      const turn = ease(Math.min(1, p / 0.7)); // the turn finishes at full dash length...
      const settle = ease(Math.max(0, (p - 0.55) / 0.45)); // ...then the upright bar relaxes to the meter's height
      const s = raw * env;
      const meter = WAVE_MIN + (WAVE_MAX - WAVE_MIN) * s;
      const shut = 0.3 + 0.24 * Math.exp(-((((i / (WAVE_BARS - 1)) - glint) / 0.14) ** 2));
      const scaleY = ((WAVE_DASH + (meter - WAVE_DASH) * settle) / WAVE_MAX).toFixed(4);
      const transform = turn < 1 ? `rotate(${(90 * (1 - turn)).toFixed(1)}deg) scaleY(${scaleY})` : `scaleY(${scaleY})`;
      const opacity = (shut + (0.24 + 0.70 * s - shut) * settle).toFixed(2);
      const drawn = `${transform}|${opacity}`;
      if (waveDrawn[i] === drawn) continue;
      waveDrawn[i] = drawn;
      const style = waveBars[i].style;
      style.transform = transform; style.opacity = opacity;
    }
    const level = Math.round(waveCalm * WAVE_LEVEL_STEPS) / WAVE_LEVEL_STEPS;
    if (level !== waveLevelDrawn) {
      waveLevelDrawn = level;
      micBtn.style.setProperty('--mic-level', level.toFixed(3));
      composerEl.style.setProperty('--mic-level', level.toFixed(3));
    }
  }
  let micStartingTimer;
  // One microphone, and only the window the text will land in (the one used last) shows it: the host sends every other window
  // `idle`, with `elsewhere` set while a recording or transcription runs in another chat. A click or focus here makes this window
  // the target, and a recording that is still running then moves here.
  let micElsewhere = ''; // '' | 'recording' | 'processing': what another chat is doing with the microphone
  for (const type of ['pointerdown', 'focusin']) document.addEventListener(type, () => vscode.postMessage({ type: 'windowActive' }), true);
  window.addEventListener('focus', () => vscode.postMessage({ type: 'windowActive' }));
  function applyMicState(message) {
    const { state } = message;
    clearTimeout(micStartingTimer);
    if (state === 'starting') micStartingTimer = setTimeout(() => applyMicState({ state: 'idle' }), 8000); // the host always answers; this only unlocks a lost reply
    if (state === 'recording') voiceHold = Boolean(message.hold);
    micElsewhere = state === 'idle' ? message.elsewhere || '' : '';
    if (message.cue && (state === 'recording' || state === 'processing')) playMicCue(state === 'recording' ? 'start' : 'stop');
    micBtn.classList.toggle('recording', state === 'recording');
    micBtn.classList.toggle('is-starting', state === 'starting');
    micBtn.classList.toggle('is-busy', state === 'starting' || state === 'processing');
    micBtn.disabled = state === 'processing' || state === 'starting';
    micBtn.title =
      micElsewhere === 'recording'
        ? 'Another chat is recording. Click to move dictation to this chat'
      : micElsewhere === 'processing'
        ? 'Another chat is transcribing'
      : state === 'recording'
        ? `Listening${message.device ? ` on ${message.device}` : ''}\u2026 ${message.hold ? 'release the hotkey to transcribe' : window.VOICE_SILENCE_MS ? 'stops by itself after a pause. Click to stop now' : 'click or press the hotkey again to stop and transcribe'}, Esc to cancel`
        : state === 'processing'
          ? 'Transcribing and cleaning up\u2026'
          : state === 'starting'
            ? 'Opening microphone\u2026'
            : 'Voice input (click to record)';
    setVoiceState(state);
  }
  function setVoiceState(state) {
    const starting = state === 'starting';
    const recording = state === 'recording';
    const processing = state === 'processing';
    emptyMascot?.setListening?.(recording);
    if (starting && composerEl.classList.contains('is-voice-starting')) return; // the host's confirmation of the click's own start
    if (starting || recording) {
      voiceOverlay.hidden = false;
      micLevelAt = 0; micLevel = 0; speechMs = 0; lastSpeechAt = 0; lastVolumeAt = 0; voiceStopSent = false;
      if (starting) { waveLevel = 0; waveCalm = 0; waveLiveAt = 0; waveLastAt = 0; waveShiftAcc = 0; waveHistory.fill(0); waveDrawn.fill(''); waveLevelDrawn = -1; } // the bars may have been cleared since the last recording
      else if (!waveLiveAt) { waveLiveAt = performance.now(); waveLevel = 0; waveCalm = 0; waveShiftAcc = 0; waveHistory.fill(0); } // the closed dashes open into the live meter from here
      // One loop serves both: opening the microphone and listening are the same animation, one fading into the other.
      if (!REDUCED_MOTION.matches && !waveRunning) { waveRunning = true; waveLastAt = 0; waveFrame = requestAnimationFrame(waveStep); }
    } else {
      waveRunning = false;
      waveLiveAt = 0;
      waveLastAt = 0;
      cancelAnimationFrame(waveFrame);
      micBtn.style.removeProperty('--mic-level');
      composerEl.style.removeProperty('--mic-level');
    }
    if (processing) { waveDrawn.fill(''); waveBars.forEach((bar) => { bar.style.opacity = ''; bar.style.transform = ''; }); } // CSS collapses them to the 4px baseline
    // Written text stays visible: the meter and then the ghost lines take a row under it .
    if (starting || recording || processing) { voiceOverlay.hidden = false; clearTimeout(voiceRowTimer); openVoiceRow(); }
    composerEl.classList.toggle('is-voice', starting || recording || processing);
    composerEl.classList.toggle('is-voice-starting', starting);
    composerEl.classList.toggle('is-voice-processing', processing);
    syncVoiceStatus();
    if (!starting && !recording && !processing) {
      setScheduleArmed(scheduleArmed); // restores the placeholder
      setTimeout(parkVoiceOverlay, 280);
      // On success the transcript follows this message at once and closes the row itself; on a cancel or an error nothing comes.
      clearTimeout(voiceRowTimer); voiceRowTimer = setTimeout(closeVoiceRow, 180);
    }
    renderComposerState(); // send is greyed out while dictating
  }
  let voiceInserting = false;
  // Last cursor/selection position placed in the composer, paired with the draft value it belongs to so a chat switch,
  // send, or programmatic replacement can never apply a stale offset.
  let voiceCursor = null;
  function rememberVoiceCursor() {
    if (typeof promptInput.selectionStart !== 'number') return;
    voiceCursor = { start: promptInput.selectionStart, end: promptInput.selectionEnd, value: promptInput.value };
  }
  for (const eventName of ['select', 'keyup', 'mouseup', 'pointerup', 'click', 'focus', 'blur']) {
    promptInput.addEventListener(eventName, rememberVoiceCursor);
  }
  function resolveVoiceSelection(value) {
    if (document.activeElement === promptInput && typeof promptInput.selectionStart === 'number') {
      return { start: promptInput.selectionStart, end: promptInput.selectionEnd };
    }
    if (voiceCursor && voiceCursor.value === value) {
      return {
        start: Math.max(0, Math.min(voiceCursor.start, value.length)),
        end: Math.max(0, Math.min(voiceCursor.end, value.length)),
      };
    }
    return { start: value.length, end: value.length };
  }
  // Computes where and how a dictated transcript lands inside `currentValue` for the given cursor/selection range.
  // Empty box replaces whitespace; collapsed cursor at the end keeps the new-line landing (unless already preceded by
  // whitespace); cursor in the middle or over a selection inserts right there with smart spacing.
  function planVoiceInsertion(currentValue, selStart, selEnd, text) {
    if (!currentValue.trim()) {
      return { start: 0, end: currentValue.length, lead: '', trail: '', added: text, atEnd: true, cursorAfter: text.length };
    }
    const start = Math.max(0, Math.min(selStart, currentValue.length));
    const end = Math.max(start, Math.min(selEnd, currentValue.length));
    if (start === end && start === currentValue.length) {
      const lead = /\s$/.test(currentValue) ? '' : '\n';
      const added = `${lead}${text}`;
      return { start, end, lead, trail: '', added, atEnd: true, cursorAfter: start + added.length };
    }
    const before = currentValue.slice(0, start);
    const after = currentValue.slice(end);
    const lead = !before || /\s$/.test(before) || /^[,.;:!?)\]}]/.test(text) ? '' : ' ';
    const trail = !after || /^\s/.test(after) || /^[,.;:!?)\]}]/.test(after) ? '' : ' ';
    const added = `${lead}${text}${trail}`;
    return { start, end, lead, trail, added, atEnd: false, cursorAfter: start + lead.length + text.length };
  }
  // The transcript lands at the user's blinking cursor (or replaces the active selection). It goes in through the editing
  // stack (execCommand), so one Ctrl+Z takes the whole dictation back. When appending at the end, the new lines wipe in
  // where the ghost lines stood and the composer springs to its new height.
  function insertVoiceDraft(text) {
    clearTimeout(voiceRowTimer);
    const currentValue = promptInput.value;
    const had = currentValue.trim();
    const { start, end } = resolveVoiceSelection(currentValue);
    const plan = planVoiceInsertion(currentValue, start, end, text);
    const from = promptInput.offsetHeight;
    const keep = had && plan.atEnd ? promptInput.scrollHeight - (voiceRowOpen ? VOICE_ROW : 0) : 0; // where the old text ends
    voiceRowOpen = false;
    composerEl.classList.remove('has-voice-row');
    promptInput.focus();
    promptInput.setSelectionRange(plan.start, plan.end);
    voiceInserting = true;
    if (!document.execCommand('insertText', false, plan.added)) {
      promptInput.value = `${currentValue.slice(0, plan.start)}${plan.added}${currentValue.slice(plan.end)}`;
    }
    voiceInserting = false;
    autoGrow(); renderComposerState();
    promptInput.setSelectionRange(plan.cursorAfter, plan.cursorAfter);
    voiceCursor = { start: plan.cursorAfter, end: plan.cursorAfter, value: promptInput.value };
    if (plan.atEnd) promptInput.scrollTop = promptInput.scrollHeight;
    animateComposerHeight(from);
    if (plan.atEnd) revealFrom(keep);
    return {
      prefix: `${currentValue.slice(0, plan.start)}${plan.lead}`,
      suffix: `${plan.trail}${currentValue.slice(plan.end)}`,
    };
  }
  // Sending ends edit monitoring; detected corrections retain their visible cancel window.
  function flushVoiceDraft() {
    if (!lastVoiceDraft) return;
    if (lastVoiceDraft.ready && promptInput.value.trim()) checkVoiceCorrections();
    else resetVoiceCorrections();
    lastVoiceDraft = null;
    voiceSource = '';
  }
  let beforeCorrection = null;
  promptInput.addEventListener('beforeinput', event => {
    beforeCorrection = !voiceInserting && event.isTrusted ? {
      value: promptInput.value, start: promptInput.selectionStart, end: promptInput.selectionEnd,
    } : null;
  });
  promptInput.addEventListener('input', event => {
    const before = beforeCorrection;
    beforeCorrection = null;
    if (voiceInserting) return;
    rememberVoiceCursor();
    if (!promptInput.value.trim()) voiceSource = '';
    if (!before || !event.isTrusted || /^history/.test(event.inputType)) {
      lastVoiceDraft = null;
      resetVoiceCorrections();
      return;
    }
    const value = promptInput.value;
    const deleting = event.inputType.startsWith('delete');
    const start = deleting ? promptInput.selectionStart : before.start;
    const end = deleting ? start + before.value.length - value.length : before.end;
    const removed = before.value.slice(start, end);
    const inside = lastVoiceDraft && before.value.startsWith(lastVoiceDraft.prefix) && before.value.endsWith(lastVoiceDraft.suffix)
      && start >= lastVoiceDraft.prefix.length && end <= before.value.length - lastVoiceDraft.suffix.length;
    if (removed && (!inside || !lastVoiceDraft.edited)) {
      // Widen to whole space-separated tokens: an edit inside a pasted link keeps the full link, which is never learned.
      const prefix = before.value.slice(0, start).replace(/\S+$/u, '');
      const suffix = before.value.slice(end).replace(/^\S+/u, '');
      // Preserve the dictated span when an editor replaces the whole textarea in one input.
      if (!lastVoiceDraft || !before.value.startsWith(lastVoiceDraft.prefix) || !value.startsWith(lastVoiceDraft.prefix)
        || !value.endsWith(lastVoiceDraft.suffix) || start !== 0 || end !== before.value.length) {
        lastVoiceDraft = { original: before.value.slice(prefix.length, before.value.length - suffix.length), prefix, suffix };
      }
      lastVoiceDraft.edited = true;
    } else if (!inside) {
      lastVoiceDraft = null;
    }
    if (lastVoiceDraft?.edited) {
      if (deleting) {
        lastVoiceDraft.ready = false;
        lastVoiceDraft.gap = promptInput.selectionStart;
      } else if (removed || lastVoiceDraft.ready || start === lastVoiceDraft.gap) {
        lastVoiceDraft.ready = true;
      } else {
        lastVoiceDraft = null;
      }
    }
    resetVoiceCorrections(!!value.trim());
    if (deleting) showVoiceCorrections([]);
    if (lastVoiceDraft?.ready && value.trim()) voiceEditTimer = setTimeout(() => checkVoiceCorrections(), 700);
  });

  // The pill is the way back to the prompts: it jumps to the chat holding the next one to go out;
  // hovering grows the pill leftward into a card listing its chats (the marks and names of Recent in the
  // sidebar: each chat's project icon). The card is a child of the pill, like the usage ring's, so the two are one surface.
  const scheduledChats = () => {
    const byChat = new Map();
    for (const task of activeTasks().filter((entry) => entry.status === 'pending' && entry.chatId)) {
      const entry = byChat.get(task.chatId) || { id: task.chatId, count: 0, at: Infinity, agent: task.model };
      entry.count += 1;
      entry.at = Math.min(entry.at, fireTimeOf(task) || Infinity);
      byChat.set(task.chatId, entry);
    }
    return [...byChat.values()].sort((a, b) => a.at - b.at);
  };
  const schedPill = document.createElement('span');
  schedPill.className = 'sched-pill';
  schedPill.inert = true; // not focusable or clickable until it is open
  queueBtn.prepend(schedPill);
  let schedLeaveTimer;
  const queueTitle = () => `${activeTasks().length} scheduled prompt${activeTasks().length === 1 ? '' : 's'}`;
  /** The chat's project icon, as in Recent; a chat without a project (or before the projects arrive) keeps the agent's logo. */
  function schedMark(session, agent) {
    const project = session?.projectId ? window.railProjectMark?.(session.projectId) : null;
    if (project) return project;
    const logo = document.createElement('span');
    logo.className = 'sched-pill-agent';
    logo.innerHTML = iconFor(agent);
    return logo;
  }
  /** Fills the card. Rebuilt when the set of chats changes; otherwise only the countdowns move. */
  function renderSchedPill() {
    if (!queueBtn.classList.contains('is-sched-open')) return;
    const chats = scheduledChats();
    if (!chats.length) { closeSchedPill(true); return; }
    const key = JSON.stringify([railMarks, chats.map(entry => {
      const session = historySessions.find(item => item.id === entry.id);
      return [entry.id, entry.count, session?.title, session?.preview, session?.projectId, session?.models];
    })]);
    const metaOf = (entry) => `${entry.count} scheduled${Number.isFinite(entry.at) ? ` · ${formatCountdown(entry.at - Date.now())}` : ''}`;
    if (schedPill.dataset.key !== key) {
      schedPill.dataset.key = key;
      schedPill.style.setProperty('--rows', chats.length);
      schedPill.replaceChildren(...chats.map((entry) => {
        const session = historySessions.find((item) => item.id === entry.id);
        const agent = (session?.models || []).at(-1) || entry.agent;
        const row = document.createElement('span');
        row.className = 'sched-pill-row';
        row.tabIndex = 0;
        row.setAttribute('role', 'button');
        row.innerHTML = '<span class="sched-pill-mark"></span><span class="sched-pill-title"></span><span class="sched-pill-meta"></span>';
        row.querySelector('.sched-pill-mark').append(schedMark(session, agent));
        row.querySelector('.sched-pill-title').textContent = session?.title || session?.preview || 'Chat';
        row.classList.toggle('is-here', entry.id === currentChatId);
        const go = (event) => { event.stopPropagation(); closeSchedPill(true); if (entry.id !== currentChatId) vscode.postMessage({ type: 'restoreChat', id: entry.id }); };
        row.addEventListener('click', go);
        row.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); go(event); } });
        return row;
      }));
    }
    chats.forEach((entry, i) => { schedPill.children[i].querySelector('.sched-pill-meta').textContent = metaOf(entry); });
  }
  function openSchedPill() {
    clearTimeout(schedLeaveTimer);
    if (queueBtn.classList.contains('is-sched-open') || !scheduledChats().length) return;
    queueBtn.classList.add('is-sched-open');
    queueBtn.removeAttribute('title'); // the native tooltip would sit on top of the card
    schedPill.inert = false;
    renderSchedPill();
  }
  function closeSchedPill(now = false) {
    clearTimeout(schedLeaveTimer);
    const close = () => {
      queueBtn.classList.remove('is-sched-open');
      schedPill.inert = true;
      queueBtn.title = queueTitle();
    };
    if (now) close(); else schedLeaveTimer = setTimeout(close, 140);
  }
  queueBtn.addEventListener('mouseenter', openSchedPill);
  queueBtn.addEventListener('mouseleave', () => closeSchedPill());
  queueBtn.addEventListener('focusin', () => { if (queueBtn.matches(':focus-visible, :has(:focus-visible)')) openSchedPill(); });
  queueBtn.addEventListener('focusout', (event) => { if (!queueBtn.contains(event.relatedTarget)) closeSchedPill(); });
  queueBtn.addEventListener('keydown', (event) => { if (event.key === 'Escape' && queueBtn.classList.contains('is-sched-open')) { event.stopPropagation(); closeSchedPill(true); queueBtn.focus(); } });
  queueBtn.addEventListener('click', () => {
    const chats = scheduledChats();
    // Tasks from before they were tied to a chat have no chat to jump to: the old list opens.
    if (!chats.length) { if (!queueModal.el.hidden) { closeModal(queueModal.el); return; } queuePinned = false; renderQueue(); openModal(queueModal); return; }
    if (chats[0].id !== currentChatId) vscode.postMessage({ type: 'restoreChat', id: chats[0].id }); else promptInput.focus();
  });
  newChatBtn.addEventListener('click', () => { if (editingQueue) finishQueueEdit(); clearEmptyState(); vscode.postMessage({ type: 'newChat' }); });
  historyBtn.addEventListener('click', () => { if (toggleModal(historyModal)) vscode.postMessage({ type: 'requestHistory' }); });
  terminalBtn?.addEventListener('click', () => {
    // The only action that ever reveals the real VS Code terminal — an
    // explicit escape hatch for debugging, not something a tab click does.
    vscode.postMessage({ type: 'focusTerminal', agentId: activeAgent });
  });


  // ---------- Markdown rendering (no remote scripts: CSP forbids them) ----------

  function escapeHtml(str) {
    return str.replace(/[&<>"']/g, (c) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    })[c]);
  }

  // Everything is escaped first; only the constructs below turn back into
  // markup, so agent output can never inject arbitrary HTML into the webview.
  // Math goes through the bundled KaTeX (media/vendor/katex).

  function renderMath(tex, display) {
    try {
      if (window.katex) return window.katex.renderToString(tex.trim(), { displayMode: display, throwOnError: false, strict: 'ignore', output: 'html' });
    } catch { /* fall through to the raw source */ }
    return `<code class="math-fallback">${escapeHtml(tex.trim())}</code>`;
  }

  function renderEmphasis(s) {
    return s
      .replace(/(\*\*\*|___)(?=\S)([\s\S]*?\S)\1/g, '<strong><em>$2</em></strong>')
      .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '<strong>$2</strong>')
      .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>')
      .replace(/(^|[^*\w])\*(?=\S)([^*]*?\S)\*(?![*\w])/g, '$1<em>$2</em>')
      .replace(/(^|[^_\w])_(?=\S)([^_]*?\S)_(?![_\w])/g, '$1<em>$2</em>');
  }

  // A short list of harmless inline HTML, plus a colour-only <span>.
  const SAFE_TAGS = /&lt;(\/?)(mark|kbd|sub|sup|u|s|del|ins|small|details|summary|br)\s*\/?&gt;/gi;
  const COLOR_SPAN = /&lt;span style=(?:&quot;|&#39;)\s*color:\s*(#[0-9a-f]{3,8}|[a-z]{3,20})\s*;?\s*(?:&quot;|&#39;)&gt;/gi;
  function allowHtml(s) {
    return s.replace(SAFE_TAGS, '<$1$2>').replace(COLOR_SPAN, '<span style="color:$1">').replace(/&lt;\/span&gt;/gi, '</span>');
  }

  // P17-P: file & folder references become badges: type icon, basename, full path on hover, click opens at the line.
  // Allow digit-leading extensions like .3mf and .7z (require at least one letter so decimals/versions like 15.6 don't match).
  const FILE_REF = /^([^<>"|?*\r\n]+\.((?:[a-z][a-z0-9_+-]{0,15}|[0-9]+[a-z][a-z0-9_+-]{0,14})))(?:#L?(\d+)(?:-L?\d+)?|:(\d+)(?::\d+)?)?$/i;
  const LINE_SUFFIX_RE = /(?:#L?(\d+)(?:-L?\d+)?|:(\d+)(?:[:-]\d+)?)$/i;
  const EXTENSIONLESS_FILE = /(?:^|[\\/])(Makefile|GNUmakefile|Dockerfile|Containerfile|Justfile|Jenkinsfile|Vagrantfile|Gemfile|Rakefile|Brewfile|Procfile|Caddyfile|CMakeLists|LICENSE|LICENCE|README|CHANGELOG|AUTHORS|NOTICE|COPYING|BUILD|WORKSPACE|OWNERS|CODEOWNERS)$/i;
  const DOTFILE_RE = /(?:^|[\\/])(\.(?:env(?:\.[\w.-]+)?|gitignore|gitattributes|gitmodules|editorconfig|dockerignore|npmignore|npmrc|nvmrc|eslintrc(?:\.[\w.-]+)?|prettierrc(?:\.[\w.-]+)?|babelrc|browserslistrc|htaccess|bashrc|zshrc|profile|clang-format|clang-tidy|flake8|pylintrc|python-version|node-version|tool-versions))$/i;
  const CODE_IDENT_COLLISION = /^(?:console\.log|process\.env|res\.json|req\.json|req\.body|window\.[a-z]+|document\.[a-z]+|import\.meta|module\.exports|object\.keys|array\.from)$/i;
  // Strip file:// while preserving a leading '/' on POSIX paths (/home/...) and removing it only before Windows drives (C:/...).
  function stripFileUri(ref) {
    let s = String(ref || '').trim();
    const hadScheme = /^file:\/\//i.test(s);
    if (hadScheme) {
      s = s.replace(/^file:\/\/(?:localhost)?/i, '');
      if (s.startsWith('/')) s = s.replace(/^\/+/, '/');
    }
    try { s = decodeURIComponent(s); } catch { /* keep as written */ }
    if (hadScheme && /^\/[a-z]:/i.test(s)) s = s.slice(1);
    return s;
  }
  const fileSvg = (d) => `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const FOLDER_ICON = fileSvg('<path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h2.8l1.3 1.5h4.9A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z"/>');
  const FILE_ICONS = {
    doc: fileSvg('<path d="M9.5 1.75H4.25a1 1 0 0 0-1 1v10.5a1 1 0 0 0 1 1h7.5a1 1 0 0 0 1-1V4.75z"/><path d="M9.5 1.75v3h3M5.5 8.5h5M5.5 11h3.5"/>'),
    code: fileSvg('<path d="M9.5 1.75H4.25a1 1 0 0 0-1 1v10.5a1 1 0 0 0 1 1h7.5a1 1 0 0 0 1-1V4.75z"/><path d="M9.5 1.75v3h3M6.75 8 5.5 9.5l1.25 1.5M9.25 8l1.25 1.5-1.25 1.5"/>'),
    image: fileSvg('<rect x="2.25" y="2.75" width="11.5" height="10.5" rx="1.5"/><circle cx="6" cy="6.5" r="1.1"/><path d="m13.75 10.5-3.5-3.25-6.5 6"/>'),
    audio: fileSvg('<path d="M3 6.25h2.5L9 3.25v9.5l-3.5-3H3z"/><path d="M11.5 5.5a3.5 3.5 0 0 1 0 5M13.25 4a5.5 5.5 0 0 1 0 8"/>'),
    video: fileSvg('<rect x="2" y="3.25" width="12" height="9.5" rx="1.5"/><path d="m6.75 6 3.5 2-3.5 2z" fill="currentColor" stroke="none"/>'),
    archive: fileSvg('<rect x="2.5" y="2.75" width="11" height="10.5" rx="1.5"/><path d="M2.5 6.25h11M7.5 6.25v2.25M8.5 8.5v2.25"/>'),
    cad: fileSvg('<path d="M8 2.1 13.4 5.2v5.6L8 13.9 2.6 10.8V5.2z"/><path d="M2.6 5.2 8 8.3l5.4-3.1M8 8.3v5.6"/>'),
    folder: FOLDER_ICON,
  };
  const CHAT_IMAGE_EXTS = new Set(['png', 'apng', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'bmp', 'ico']);
  // Which FILE_ICONS glyph an extension gets; anything unlisted is a plain doc.
  const FILE_KIND = Object.fromEntries([
    ...['js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'astro', 'css', 'scss', 'sass', 'less', 'html', 'htm', 'json', 'jsonc', 'jsonl', 'py', 'ps1', 'psm1', 'psd1', 'sh', 'bash', 'zsh', 'fish', 'bat', 'cmd', 'yml', 'yaml', 'toml', 'rs', 'go', 'c', 'h', 'cpp', 'cc', 'cxx', 'hpp', 'hxx', 'ino', 'java', 'kt', 'kts', 'swift', 'rb', 'php', 'sql', 'xml', 'vue', 'svelte', 'qml', 'qrc', 'ui', 'cmake', 'mk', 'gradle', 'dart', 'zig', 'nim', 'lua', 'r', 'ipynb', 'proto', 'graphql', 'gql', 'prisma', 'tf', 'hcl', 'nix', 'glsl', 'wgsl', 'hlsl', 'cs', 'fs', 'vb', 'ex', 'exs', 'erl', 'hs', 'ml', 'clj', 'scala', 'groovy', 'pl', 'awk', 'sed', 'ini', 'cfg', 'conf', 'service', 'socket', 'timer', 'desktop', 'rules', 'gitignore', 'gitattributes', 'gitmodules', 'editorconfig', 'dockerignore', 'npmrc', 'nvmrc', 'eslintrc', 'prettierrc', 'makefile', 'gnumakefile', 'dockerfile', 'containerfile', 'justfile', 'env'].map((ext) => [ext, 'code']),
    ...[...CHAT_IMAGE_EXTS, 'tif', 'tiff', 'heic', 'psd'].map((ext) => [ext, 'image']),
    ...['wav', 'mp3', 'ogg', 'flac', 'm4a', 'aac', 'opus', 'wma', 'aiff'].map((ext) => [ext, 'audio']),
    ...['mp4', 'webm', 'mov', 'mkv', 'avi', 'm4v', 'ogv'].map((ext) => [ext, 'video']),
    ...['zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar', 'deb', 'rpm', 'dmg', 'apk', 'vsix', 'iso'].map((ext) => [ext, 'archive']),
    ...['stl', 'obj', 'step', 'stp', 'igs', 'iges', '3mf', 'ply', 'glb', 'gltf', 'off', 'amf', 'dxf', 'dwg', 'gtl', 'gbl', 'gts', 'gbs', 'gto', 'gbo', 'gko', 'gtp', 'gbp', 'gm1', 'gm2', 'g1', 'g2', 'g3', 'g4', 'gbr', 'drl', 'xln', 'pos'].map((ext) => [ext, 'cad']),
    ['dir', 'folder'],
  ]);
  const KNOWN_FILE_EXTENSIONS = new Set([
    ...Object.keys(FILE_KIND),
    'md', 'markdown', 'mdx', 'txt', 'log', 'tex', 'bib', 'rst', 'adoc', 'org', 'csv', 'tsv',
    'pdf', 'docx', 'doc', 'xlsx', 'xls', 'pptx', 'ppt', 'pages', 'numbers', 'key', 'odt', 'ods', 'odp', 'rtf', 'epub',
    'sqlite', 'db', 'lock', 'map', 'patch', 'diff', 'wasm', 'so', 'dll', 'dylib', 'exe', 'msi',
    'ics',
    'ttf', 'otf', 'woff', 'woff2', 'stl', 'obj', 'glb', 'gltf', '3mf', 'ply', 'off', 'amf', 'step', 'stp', 'igs', 'iges', 'dxf', 'dwg', 'gtl', 'gbl', 'gts', 'gbs', 'gto', 'gbo', 'gko', 'gtp', 'gbp', 'gm1', 'gm2', 'g1', 'g2', 'g3', 'g4', 'gbr', 'drl', 'xln', 'pos', 'plist', 'sln', 'csproj', 'pbtxt',
  ]);
  const CHAT_IMAGE_CAP = 4; // sweet spot: 1 featured, 2 side-by-side before/after, or up to 2x2 grid; extra fold behind a pill
  const STANDALONE_IMAGE_RE = /^\s*!\[([^\]\r\n]*)\]\((?:<([^<>\r\n]+)>|([^\r\n)]+))\)\s*$/;
  // Dotenv files (.env, .env.local, .env.production) have no real extension, so they get their own test.
  const ENV_FILE = /(?:^|[\\/])\.env(?:\.[\w-]+)*$/i;
  function parseLocalImageRef(ref) {
    if (!ref || /^(https?|mailto):/i.test(ref)) return null;
    const match = FILE_REF.exec(stripFileUri(ref));
    if (!match) return null;
    const file = match[1];
    if (!file || file.includes('\u0000')) return null;
    const ext = match[2].toLowerCase();
    if (!CHAT_IMAGE_EXTS.has(ext)) return null;
    return { file, ext, base: file.split(/[\\/]/).pop() || file };
  }
  const normImageKey = (file) => String(file || '').replaceAll('\\', '/').replace(/\/+/g, '/').trim();
  const canMarkupChatImage = (ext) => /^(?:png|jpe?g|webp|avif|bmp)$/i.test(String(ext || ''));
  const IMAGE_SKEL_ICON = '<svg class="chat-image-skel-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4.5" width="18" height="15" rx="2.5"/><circle cx="9" cy="9.5" r="1.5"/><path d="M21 15.5 16.5 11 9.5 18"/><path d="M12.5 15 10 12.5 4.5 18"/></svg>';
  function chatImageCardHtml({ file, ext, label, explicit }) {
    const shown = label || file.split(/[\\/]/).pop() || file;
    const markBtn = canMarkupChatImage(ext)
      ? `<button type="button" class="chat-image-markup" title="Mark up &amp; answer" aria-label="Mark up ${escapeHtml(shown)}">${MARKUP_ICON}</button>`
      : '';
    return `<figure class="chat-image-card is-loading${ext === 'svg' ? ' is-svg' : ''}" data-path="${escapeHtml(file)}" data-label="${escapeHtml(shown)}" data-ext="${escapeHtml(ext)}" data-explicit="${explicit ? '1' : '0'}" aria-busy="true"><div class="chat-image-head"><figcaption class="chat-image-caption" title="${escapeHtml(shown)}">${escapeHtml(shown)}</figcaption><div class="chat-image-actions">${markBtn}<button type="button" class="chat-image-download" title="Download" aria-label="Download ${escapeHtml(shown)}">${DOWNLOAD_ICON}</button><button type="button" class="chat-image-popout" title="Open in VS Code" aria-label="Open ${escapeHtml(shown)} in VS Code">${OPEN_ICON}</button></div></div><button type="button" class="chat-image-stage" aria-label="Preview ${escapeHtml(shown)}"><span class="chat-image-skeleton" aria-hidden="true">${IMAGE_SKEL_ICON}</span></button></figure>`;
  }
  function fileBadge(ref, label, { explicit = false } = {}) {
    if (!ref || /^(https?|mailto|javascript|data):|^#/i.test(String(ref).trim())) return null;
    const hadScheme = /^file:\/\//i.test(String(ref).trim());
    const cleaned = stripFileUri(ref);
    if (!cleaned || cleaned.includes('\u0000') || /[\r\n<>"|?*]/.test(cleaned)) return null;
    const lineMatch = LINE_SUFFIX_RE.exec(cleaned);
    const line = lineMatch ? (lineMatch[1] || lineMatch[2] || '') : '';
    const file = lineMatch ? cleaned.slice(0, lineMatch.index) : cleaned;
    if (!file) return null;
    // Folder links (explicit trailing slash on the target or on an explicit link label like `[STL/](file:///.../STL)`).
    const looksLikeFolder = (/[\\/]$/.test(file) && file.length > 1)
      || (explicit && /[\\/]$/.test(String(label || '').trim()) && !FILE_REF.test(file) && !DOTFILE_RE.test(file) && !EXTENSIONLESS_FILE.test(file));
    if (looksLikeFolder) {
      const trimmed = file.replace(/[\\/]+$/, '');
      const base = `${trimmed.split(/[\\/]/).pop() || trimmed}/`;
      const shown = file.replace(/^\/?[a-z]:\//i, '');
      return `<button type="button" class="file-badge is-folder" data-ext="dir" data-dir="1" data-path="${escapeHtml(file)}" data-line="" title="${escapeHtml(`Open folder: ${shown}`)}">${FILE_ICONS.folder}<span>${escapeHtml(label || base)}</span></button>`;
    }
    let ext = '';
    if (ENV_FILE.test(file)) ext = 'env';
    else if (DOTFILE_RE.test(file)) ext = file.split(/[\\/]/).pop().slice(1).split('.')[0].toLowerCase();
    else if (EXTENSIONLESS_FILE.test(file)) ext = file.split(/[\\/]/).pop().toLowerCase();
    else {
      const m = FILE_REF.exec(file);
      if (m) ext = m[2].toLowerCase();
    }
    if (!explicit && !hadScheme) {
      if (!ext || (!KNOWN_FILE_EXTENSIONS.has(ext) && !DOTFILE_RE.test(file) && !EXTENSIONLESS_FILE.test(file))) return null;
    }
    const base = file.split(/[\\/]/).pop() || file;
    const shown = file.replace(/^\/?[a-z]:\//i, '');
    const browser = /^html?$/.test(ext) && !line;
    const calendar = ext === 'ics' && !line;
    const kind = FILE_KIND[ext] || 'doc';
    const action = !line && CHAT_IMAGE_EXTS.has(ext) ? 'Preview: ' : ext === 'pdf' ? 'Open in editor: ' : browser ? 'Open in browser: ' : calendar ? 'Open in calendar: ' : '';
    return `<button type="button" class="file-badge" data-ext="${escapeHtml(ext)}" data-kind="${escapeHtml(kind)}" data-path="${escapeHtml(file)}" data-line="${line}" title="${escapeHtml(action + shown + (line ? `:${line}` : ''))}">${FILE_ICONS[kind]}<span>${escapeHtml(label || base)}${line ? `<small>:${line}</small>` : ''}</span></button>`;
  }
  function parseFallbackPaths(raw) {
    if (!raw) return [];
    if (Array.isArray(raw)) return raw.filter((v) => typeof v === 'string' && v);
    try { const parsed = JSON.parse(raw); return Array.isArray(parsed) ? parsed.filter((v) => typeof v === 'string' && v) : []; } catch { return []; }
  }
  function isAbsoluteFileRef(ref) {
    const s = String(ref || '').trim();
    return /^(?:file:\/\/|\/|\\|[a-zA-Z]:[\\/]|~(?:[\\/]|$))/.test(s);
  }
  function joinScopedFolder(dir, rel) {
    const cleanDir = String(dir || '').replaceAll('\\', '/').replace(/\/+$/, '');
    const cleanRel = String(rel || '').replaceAll('\\', '/').replace(/^\.\//, '');
    if (!cleanDir) return cleanRel;
    if (!cleanRel) return `${cleanDir}/`;
    if (cleanRel.toLowerCase().startsWith(`${cleanDir.toLowerCase()}/`)) return cleanRel;
    return `${cleanDir}/${cleanRel}`;
  }
  /**
   * Agents often introduce a folder ("Files are in OptiAim_B_Brille_V21_SolidCraft/:") and then list bare filenames
   * or subfolders underneath in bullets. Attach the enclosing folder path to those badges (keeping the original bare
   * ref as a fallback) so clicking opens the file in VS Code and inline previews (PDF/image/CAD/etc.) resolve automatically.
   */
  function scopeRelativeFileBadges(container) {
    if (!container) return;
    const directBadges = (el) => [...el.querySelectorAll('.file-badge')].filter((badge) => {
      let cur = badge.parentElement;
      while (cur && cur !== el) {
        if (cur.tagName === 'UL' || cur.tagName === 'OL') return false;
        cur = cur.parentElement;
      }
      return true;
    });
    const folderFromIntro = (el) => {
      const badges = directBadges(el);
      const dirs = badges.filter((b) => b.dataset.dir === '1' && (b.dataset.path || b.dataset.rawPath));
      if (!dirs.length) return '';
      const hasFiles = badges.some((b) => b.dataset.dir !== '1');
      const tailText = (el.textContent || '').trim();
      if (!hasFiles || /:\s*$/.test(tailText)) return dirs.at(-1).dataset.path || dirs.at(-1).dataset.rawPath || '';
      return '';
    };
    const applyScope = (badge, candidateBases) => {
      const rawPath = badge.dataset.rawPath || badge.dataset.path || '';
      if (!rawPath || isAbsoluteFileRef(rawPath) || rawPath.startsWith('..') || rawPath.startsWith('./')) return rawPath;
      const bases = candidateBases.filter(Boolean);
      if (!bases.length) return rawPath;
      const scoped = joinScopedFolder(bases[0], rawPath);
      if (scoped === rawPath) return rawPath;
      const fallbacks = [];
      const seen = new Set([scoped.toLowerCase()]);
      for (const base of bases.slice(1)) {
        const alt = joinScopedFolder(base, rawPath);
        if (alt && !seen.has(alt.toLowerCase())) { seen.add(alt.toLowerCase()); fallbacks.push(alt); }
      }
      if (!seen.has(rawPath.toLowerCase())) fallbacks.push(rawPath);
      badge.dataset.rawPath = rawPath;
      badge.dataset.path = scoped;
      if (fallbacks.length) badge.dataset.fallbackPaths = JSON.stringify(fallbacks);
      const shown = scoped.replace(/^\/?[a-z]:\//i, '');
      if (badge.dataset.dir === '1') {
        badge.title = `Open folder: ${shown}`;
      } else {
        const ext = (badge.dataset.ext || '').toLowerCase();
        const line = badge.dataset.line || '';
        const action = !line && CHAT_IMAGE_EXTS.has(ext) ? 'Preview: ' : ext === 'pdf' ? 'Open in editor: ' : /^html?$/.test(ext) && !line ? 'Open in browser: ' : ext === 'ics' && !line ? 'Open in calendar: ' : '';
        badge.title = action + shown + (line ? `:${line}` : '');
      }
      return scoped;
    };
    const scopeList = (listEl, baseDirs) => {
      for (const li of listEl.children) {
        if (li.tagName !== 'LI') continue;
        const inlineDirs = [];
        for (const badge of directBadges(li)) {
          const isDir = badge.dataset.dir === '1';
          const effective = applyScope(badge, [...inlineDirs, ...baseDirs]);
          if (isDir && effective && !inlineDirs.length) inlineDirs.push(effective);
        }
        for (const nested of li.children) {
          if (nested.tagName === 'UL' || nested.tagName === 'OL') scopeList(nested, [...inlineDirs, ...baseDirs]);
        }
      }
    };
    let activeFolder = '';
    for (const el of container.children) {
      const tag = el.tagName;
      if (tag === 'P' || /^H[1-6]$/.test(tag)) {
        activeFolder = folderFromIntro(el);
      } else if (tag === 'UL' || tag === 'OL') {
        scopeList(el, activeFolder ? [activeFolder] : []);
      } else if (tag === 'BLOCKQUOTE') {
        scopeRelativeFileBadges(el);
      } else if (tag === 'HR') {
        activeFolder = '';
      }
    }
  }
  function openChatImageMarkup(path, label, previewReply = null, initialView) {
    if (!path || !window.attachmentMarkup) return;
    const launch = (reply) => {
      if (!reply || reply.error || !reply.uri) { showToast(`${reply?.error || 'Could not open image for markup'}: ${baseName(path)}`, { error: true }); return; }
      const shown = label || reply.name || baseName(path);
      void window.attachmentMarkup.open({
        initialView, src: reply.uri,
        name: shown,
        items: [],
        confirmLabel: 'Attach to Message',
        onDone: ({ dataUrl, markup }) => {
          if (!dataUrl || !markup?.items?.length) return;
          vscode.postMessage({ type: 'saveMarkup', chatId: currentChatId, path: reply.path || path, data: dataUrl, markup, source: 'chat' });
          promptInput.focus();
        },
        onCancel: (reason) => { if (reason) showToast(reason, { error: true }); },
      });
    };
    if (previewReply) { launch(previewReply); return; }
    void loadPreview(path).then(launch);
  }
  function attachmentPreviewStatus(text) {
    const status = document.createElement('div');
    status.className = 'image-lightbox-status';
    status.setAttribute('role', 'status');
    status.textContent = text;
    return { element: status };
  }
  function chatAttachmentPreview(item, reply, close) {
    const { file, ext, label } = item;
    const attachment = { ...reply, path: reply?.path || file, name: reply?.name || baseName(file) };
    const options = { openPath: attachment.path };
    if (attachment.uri && reply.kind !== 'cad' && (reply.kind === 'image' || attachment.mime?.startsWith('image/') || CHAT_IMAGE_EXTS.has(ext))) {
      if (canMarkupChatImage(ext) && window.attachmentMarkup) options.markup = view => openChatImageMarkup(file, label, reply, view);
      return [attachment.uri, label, false, attachment, null, options];
    }
    if (attachment.uri && (reply.kind === 'pdf' || ext === 'pdf') && window.attachmentPdf?.viewer) {
      return [attachment.uri, label, true, attachment, null, options];
    }
    const hooks = {
      ...cadPreviewHooks({ path: attachment.path, name: attachment.name || label, source: 'chat', close }),
      cadViewport: item.card?._cadViewport || null,
      videoEl: item.card?._videoEl || null,
    };
    const viewer = window.attachmentDocs?.viewer(attachment, label, window.inlineMedia?.formatBytes || formatSize, loadPreview, hooks);
    if (viewer) return [attachment.uri, label, false, attachment, null, { ...options, viewer }];

    const status = attachmentPreviewStatus(reply?.loading ? 'Loading preview…' : reply?.error || 'Preview unavailable');
    return ['', label, false, attachment, null, { ...options, viewer: status, noDownload: true }];
  }

  function openChatAttachmentGallery(card, reply) {
    const { path: file, ext, label } = card.dataset;
    if (!file) return;
    const originFallbacks = parseFallbackPaths(card.dataset.fallbackPaths);
    const origin = { file, ext, label: label || card.querySelector('span')?.textContent?.trim() || baseName(file), reply: reply || card._preview, card, fallbackPaths: originFallbacks };
    const body = card.closest('.msg-assistant')?.querySelector('.msg-body');
    const items = [];
    const seen = new Set();
    const originKey = normImageKey(file);
    const mediaCardsByKey = new Map();
    if (body) {
      for (const mc of body.querySelectorAll('.chat-media-card')) {
        const k = normImageKey(mc.dataset.path);
        if (k) mediaCardsByKey.set(k, mc);
      }
    }
    const add = (item) => {
      const key = normImageKey(item.file);
      if (!key || seen.has(key)) return;
      seen.add(key);
      if (key === originKey) { items.push(origin); return; }
      const mc = item.card || mediaCardsByKey.get(key) || null;
      items.push(mc ? { ...item, card: mc, reply: item.reply || mc._preview } : item);
    };
    if (body) {
      // Match the transcript: explicit images, the image gallery, the media shelf, then other file links.
      for (const image of body.querySelectorAll('.chat-image-card')) {
        add({ file: image.dataset.path, ext: image.dataset.ext, label: image.dataset.label, reply: image._preview, fallbackPaths: parseFallbackPaths(image.dataset.fallbackPaths) });
      }
      const links = [...body.querySelectorAll('.file-badge:not([data-dir])')].filter(badge => !Number(badge.dataset.line)).map(badge => ({
        file: badge.dataset.path, ext: badge.dataset.ext,
        label: badge.querySelector('span')?.textContent?.trim() || baseName(badge.dataset.path),
        fallbackPaths: parseFallbackPaths(badge.dataset.fallbackPaths),
      }));
      for (const item of links.filter(item => CHAT_IMAGE_EXTS.has(item.ext))) add(item);
      for (const item of links.filter(item => window.inlineMedia?.kindForExt(item.ext))) add(item);
      for (const item of links) add(item);
    }
    add(origin);
    const index = items.indexOf(origin);
    openLightbox('', '', false, null, null, { gallery: { items, index, preview: chatAttachmentPreview } });
  }
  transcriptEl.addEventListener('click', (event) => {
    const markBtn = event.target.closest?.('.chat-image-markup');
    if (markBtn) {
      event.stopPropagation();
      const card = markBtn.closest('.chat-image-card');
      if (card) openChatImageMarkup(card.dataset.path, card.dataset.label, card._preview || null);
      return;
    }
    const dlBtn = event.target.closest?.('.chat-image-download');
    if (dlBtn) {
      event.stopPropagation();
      const card = dlBtn.closest('.chat-image-card');
      if (card) downloadAttachment({ path: card._preview?.path || card.dataset.path, name: card._preview?.name || card.dataset.label || baseName(card.dataset.path), uri: card._preview?.uri });
      return;
    }
    const popout = event.target.closest?.('.chat-image-popout');
    if (popout) {
      event.stopPropagation();
      const card = popout.closest('.chat-image-card');
      if (card) vscode.postMessage({ type: 'openFile', path: card._preview?.path || card.dataset.path });
      return;
    }
    const stage = event.target.closest?.('.chat-image-stage');
    if (stage) {
      const card = stage.closest('.chat-image-card');
      if (card && !card.classList.contains('is-generating')) openChatAttachmentGallery(card);
      return;
    }
    const mediaMore = event.target.closest?.('.chat-media-more');
    if (mediaMore) {
      expandChatMediaOverflow(mediaMore);
      return;
    }
    const more = event.target.closest?.('.chat-image-more');
    if (more) {
      expandChatImageOverflow(more);
      return;
    }
    const badge = event.target.closest?.('.file-badge');
    if (badge && !badge.dataset.line && (CHAT_IMAGE_EXTS.has(badge.dataset.ext) || window.inlineMedia?.kindForExt(badge.dataset.ext) === 'office')) {
      openChatAttachmentGallery(badge);
    } else if (badge) {
      const fallbackPaths = parseFallbackPaths(badge.dataset.fallbackPaths);
      vscode.postMessage({ type: 'openFile', path: badge.dataset.path, ...(fallbackPaths.length ? { fallbackPaths } : {}), line: Number(badge.dataset.line) || null });
    }
    const link = event.target.closest?.('a[data-external-url]');
    if (link) vscode.postMessage({ type: 'openUrl', url: link.dataset.externalUrl });
  });
  transcriptEl.addEventListener('keydown', (event) => {
    const link = event.target.closest?.('a[data-external-url]');
    if (event.key === 'Enter' && !event.repeat && link) {
      event.preventDefault();
      link.click();
    }
  });

  // External URLs go through the extension host. An href also lets the editor's webview
  // opener handle the click, which can prompt even after Clanker has opened the link.
  function externalLink(url, label, className = '') {
    return `<a role="link" tabindex="0" data-external-url="${url}" title="${url}"${className ? ` class="${className}"` : ''}>${label}</a>`;
  }

  // Where a link may start after emphasis marks, brackets or quotes (the text is already HTML-escaped when these run).
  const LINK_LEAD = String.raw`(^|[\s(*_~]|&quot;|&#39;|&gt;|&lt;)`;
  const BARE_IMAGE_REF = new RegExp(`${LINK_LEAD}([\\w.-]+\\.(?:${[...CHAT_IMAGE_EXTS].join('|')}))(?=$|[\\s),;!?*_~]|\\.(?=\\s|$|[*_~])|&(?:quot|#39|gt);)`, 'gi');
  const LINK_CHAR = String.raw`(?:(?!&(?:quot|#39|lt|gt);)[^\s<\u0000])`;
  const HOST_PORT = String.raw`(?:localhost|\d{1,3}(?:\.\d{1,3}){3}|\[::1\]):\d{2,5}(?:\/${LINK_CHAR}*)?`;
  const LOCAL_ADDRESS_RE = /^(?:localhost|\d{1,3}(?:\.\d{1,3}){3}):\d{2,5}(?:\/\S*)?$/i;
  const EMAIL_RE = String.raw`[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}`;
  const EMAIL_ADDRESS_RE = new RegExp(`^${EMAIL_RE}$`);
  const mailtoFor = (address) => `mailto:${encodeURI(address)}`;
  /** A pasted address ends before the markdown or sentence punctuation around it: `**url**`, `url.`, `(url)`, but not the `)` of `/wiki/Rust_(language)`. */
  function trimLinkTail(url) {
    let end = url.length;
    for (;;) {
      const ch = url[end - 1];
      const open = url.slice(0, end).split('(').length - 1, close = url.slice(0, end).split(')').length - 1;
      if (ch && /[.,;:!?*_~'\]]/.test(ch) || (ch === ')' && close > open)) end -= 1;
      else break;
    }
    return [url.slice(0, end), url.slice(end)];
  }

  function renderInline(text, notes) {
    const slots = [];
    const raws = [];
    const hold = (html, raw) => { raws[slots.length] = raw; return `\u0000${slots.push(html) - 1}\u0000`; };
    // A link label like [`.env`](...) holds a code slot; the badge wants its plain text.
    const plain = (label) => label.replace(/\u0000(\d+)\u0000/g, (_, n) => raws[n] ?? '').replace(/^(\*{1,3}|_{1,3}|~~)(?=\S)([\s\S]*?\S)\1$/, '$2');
    let s = String(text).replaceAll('\u0000', '')
      .replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_, _ticks, code) => {
        const ref = code.trim();
        // A bare URL in backticks (how agents usually print dev-server addresses) stays code-styled but clickable.
        if (/^(?:https?:\/\/|mailto:)[^\s<>"]+$/i.test(ref)) return hold(externalLink(escapeHtml(ref), `<code>${escapeHtml(ref)}</code>`, 'code-link'));
        if (LOCAL_ADDRESS_RE.test(ref)) return hold(externalLink(escapeHtml(`http://${ref}`), `<code>${escapeHtml(ref)}</code>`, 'code-link'));
        if (EMAIL_ADDRESS_RE.test(ref)) return hold(externalLink(mailtoFor(ref), `<code>${escapeHtml(ref)}</code>`, 'code-link'));
        const singleToken = !/\s/.test(ref);
        const looksLikeFileOrDir = !CODE_IDENT_COLLISION.test(ref) && (
          /^file:\/\//i.test(ref)
          || /[\\/]/.test(ref)
          || (singleToken && (DOTFILE_RE.test(ref) || EXTENSIONLESS_FILE.test(ref) || FILE_REF.test(ref)))
        );
        const badge = looksLikeFileOrDir ? fileBadge(ref) : null;
        return hold(badge || `<code>${escapeHtml(ref)}</code>`, ref);
      })
      .replace(/!\[([^\]\r\n]*)\]\((?:<([^<>\r\n]+)>|([^\r\n)]+))\)/g, (whole, alt, wrapped, target) => {
        const badge = fileBadge((wrapped || target).trim(), plain(alt), { explicit: true });
        return badge ? hold(badge) : whole;
      })
      .replace(/\[([^\]\r\n]+)\]\((?:<([^<>\r\n]+)>|([^\r\n)]+))\)/g, (whole, label, wrapped, target) => {
        const ref = (wrapped || target).trim();
        if (EMAIL_ADDRESS_RE.test(ref)) return hold(externalLink(mailtoFor(ref), renderEmphasis(escapeHtml(label))));
        const badge = fileBadge(ref, plain(label), { explicit: true });
        return badge ? hold(badge) : whole;
      })
      .replace(/\$\$([^$]+?)\$\$/g, (_, tex) => hold(renderMath(tex, true)))
      .replace(/\\\((.+?)\\\)/g, (_, tex) => hold(renderMath(tex, false)))
      .replace(/(^|[\s([{])\$(?!\s|\$|\d)([^$\n`=;|+]{1,120}?)(?<!\s|\$)\$(?=[\s)\]},.:;!?]|$)/g, (whole, pre, tex) => {
        if (/\$[a-zA-Z_]/.test(tex)) return whole;
        return pre + hold(renderMath(tex, false));
      });
    s = escapeHtml(s)
      .replace(/\[([^\]]+)\]\(((?:https?:\/\/|mailto:)[^\s)\u0000]+)\)/gi, (_, label, url) => hold(externalLink(url, renderEmphasis(label))))
      .replace(/&lt;((?:https?:\/\/|mailto:)(?:(?!&gt;)[^\s\u0000])+?)&gt;/gi, (_, url) => hold(externalLink(url, url.replace(/^mailto:/i, ''))))
      .replace(new RegExp(`&lt;(${EMAIL_RE})&gt;`, 'g'), (_, mail) => hold(externalLink(mailtoFor(mail), mail)))
      .replace(new RegExp(`${LINK_LEAD}(https?:\\/\\/${LINK_CHAR}+)`, 'g'), (_, pre, url) => { const [link, rest] = trimLinkTail(url); return pre + hold(externalLink(link, link)) + rest; })
      .replace(new RegExp(`${LINK_LEAD}(www\\.[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)+(?:[/?#]${LINK_CHAR}*)?)`, 'g'), (_, pre, url) => { const [link, rest] = trimLinkTail(url); return pre + hold(externalLink(`https://${link}`, link)) + rest; })
      .replace(new RegExp(`${LINK_LEAD}(${HOST_PORT})`, 'gi'), (_, pre, url) => { const [link, rest] = trimLinkTail(url); return pre + hold(externalLink(`http://${link}`, link)) + rest; })
      .replace(new RegExp(`${LINK_LEAD}(mailto:${LINK_CHAR}+)`, 'gi'), (_, pre, url) => {
        const [link, rest] = trimLinkTail(url);
        return pre + hold(externalLink(link, link.replace(/^mailto:/i, ''))) + rest;
      })
      .replace(new RegExp(`${LINK_LEAD}(${EMAIL_RE})(?![\\w@-])`, 'g'), (_, pre, mail) => pre + hold(externalLink(mailtoFor(mail), mail)))
      .replace(/(^|[\s(])(file:\/\/[^\s<\u0000)\]"']+[^\s<\u0000.,;:!?)\]'"])/gi, (whole, pre, ref) => {
        const badge = fileBadge(ref, '', { explicit: true });
        return badge ? pre + hold(badge) : whole;
      })
      .replace(new RegExp(LINK_LEAD + String.raw`((?:~[\\/]|(?:\.{1,2}[\\/])|[a-zA-Z]:[\\/]|\/(?=[a-zA-Z0-9._-])|[\w@-]{2,}[\\/])(?:[\w.%@-]+[\\/])*(?:[\w.%@-]+\.(?:[a-z][a-z0-9_+-]{0,15}|[0-9]+[a-z][a-z0-9_+-]{0,14})|\.[\w.-]+|Makefile|Dockerfile|LICENSE)(?:#L?\d+(?:-L?\d+)?|:\d+(?:[:-]\d+)?)?)(?=[\s),;!?*_~]|&quot;|&#39;|&gt;|[.:](?:\s|$|[*_~])|$)`, 'gi'), (whole, pre, ref) => {
        const badge = fileBadge(ref);
        return badge ? pre + hold(badge) : whole;
      })
      .replace(BARE_IMAGE_REF, (_, pre, file) => pre + hold(fileBadge(file)))
      .replace(new RegExp(`${LINK_LEAD}([\\w.-]+\\.ics)(?=$|[\\s),;!?*_~]|\\.(?=\\s|$|[*_~])|&(?:quot|#39|gt);)`, 'gi'), (_, pre, file) => pre + hold(fileBadge(file)))
      .replace(/\[\^([^\]\s]+)\]/g, (_, id) => hold(footnoteRef(id, notes)));
    s = allowHtml(renderEmphasis(s));
    while (/\u0000\d+\u0000/.test(s)) s = s.replace(/\u0000(\d+)\u0000/g, (_, n) => slots[n]);
    return s;
  }

  function footnoteRef(id, notes) {
    if (!notes.order.includes(id)) notes.order.push(id);
    return `<sup class="fn-ref"><a href="#fn-${notes.prefix}-${escapeHtml(id)}">${notes.order.indexOf(id) + 1}</a></sup>`;
  }

  const LIST_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
  const HR_RE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
  const FOOTNOTE_RE = /^\[\^([^\]\s]+)\]:\s*(.*)$/;
  const TABLE_SEP_RE = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;
  const MATH_OPEN_RE = /^\s*(\$\$|\\\[)/;
  const indentOf = (line) => line.match(/^\s*/)[0].replace(/\t/g, '    ').length;
  const isTableStart = (line, next) => line.includes('|') && next !== undefined && next.includes('|') && TABLE_SEP_RE.test(next);
  const startsBlock = (line, next) => /^\s{0,3}#{1,6}\s/.test(line) || HR_RE.test(line) || /^\s*>/.test(line)
    || LIST_RE.test(line) || MATH_OPEN_RE.test(line) || FOOTNOTE_RE.test(line) || STANDALONE_IMAGE_RE.test(line) || isTableStart(line, next);

  function dedent(lines) {
    const min = Math.min(...lines.filter((line) => line.trim()).map(indentOf));
    return lines.map((line) => line.replace(/\t/g, '    ').slice(Math.min(min, indentOf(line)))).join('\n');
  }

  function tableCells(line) {
    return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim());
  }

  function renderTable(lines, start, notes) {
    const align = tableCells(lines[start + 1]).map((cell) => (cell.startsWith(':') && cell.endsWith(':') ? 'center' : cell.endsWith(':') ? 'right' : 'left'));
    const row = (cells, tag) => `<tr>${cells.map((cell, c) => `<${tag} style="text-align:${align[c] || 'left'}">${renderInline(cell, notes)}</${tag}>`).join('')}</tr>`;
    let i = start + 2;
    const body = [];
    while (i < lines.length && lines[i].includes('|') && lines[i].trim()) body.push(row(tableCells(lines[i++]), 'td'));
    return [`<div class="table-wrap"><table><thead>${row(tableCells(lines[start]), 'th')}</thead><tbody>${body.join('')}</tbody></table></div>`, i];
  }

  function renderList(lines, start, notes) {
    const base = indentOf(lines[start]);
    const ordered = /\d/.test(lines[start].match(LIST_RE)[2]);
    const sibling = (line) => { const m = line.match(LIST_RE); return m && indentOf(line) === base && /\d/.test(m[2]) === ordered; };
    const items = [];
    let i = start;
    while (i < lines.length) {
      const line = lines[i];
      if (sibling(line)) { items.push({ text: line.match(LIST_RE)[3], body: [] }); i += 1; continue; }
      if (!line.trim()) {
        let j = i + 1;
        while (j < lines.length && !lines[j].trim()) j += 1;
        if (j < lines.length && (indentOf(lines[j]) > base || sibling(lines[j]))) { items[items.length - 1].body.push(''); i += 1; continue; }
        break;
      }
      if (indentOf(line) > base) { items[items.length - 1].body.push(line); i += 1; continue; }
      break;
    }
    const html = items.map(({ text, body }) => {
      const task = text.match(/^\[([ xX])\]\s+(.*)$/);
      const done = task && task[1] !== ' ';
      const head = task ? `<span class="task-box" aria-hidden="true"></span>${renderInline(task[2], notes)}` : renderInline(text, notes);
      const nested = body.some((line) => line.trim()) ? renderBlocks(dedent(body), notes) : '';
      return `<li${task ? ` class="task${done ? ' is-done' : ''}"` : ''}>${head}${nested}</li>`;
    }).join('');
    const number = ordered ? parseInt(lines[start].match(LIST_RE)[2], 10) : 1;
    const tag = ordered ? 'ol' : 'ul';
    return [`<${tag}${number !== 1 ? ` start="${number}"` : ''}>${html}</${tag}>`, i];
  }

  const AUDIO_QUOTE_RE = /^Audio clip:\s*(.+?)\s+@\s+([^\s(]+(?:\s*[–—-]\s*[^\s(]+)?)(?:\s*\(([^)]+)\))?$/i;
  const CAD_QUOTE_RE = /^CAD selection \(([^)]+)\):\s*(.+?)\s+[—–-]\s+(.+)$/i;

  function parseQuoteFileRef(raw) {
    const trimmed = String(raw || '').trim();
    const md = trimmed.match(/^\[([^\]]+)\]\((?:<([^<>]+)>|([^)]+))\)$/);
    const file = stripFileUri(md ? (md[2] || md[3]) : trimmed.replace(/^`|`$/g, ''));
    const label = md ? md[1].trim() : (baseName(file) || file);
    const extMatch = FILE_REF.exec(file);
    return { file, label, ext: extMatch ? extMatch[2].toLowerCase() : '' };
  }

  function renderBlockquote(bodyLines, notes, { separateReplyBody = false } = {}) {
    const srcMatch = bodyLines.length > 1 ? bodyLines[0].trim().match(QUOTE_HEADER) : null;
    const source = srcMatch ? srcMatch[1].trim() : '';
    const contentLines = srcMatch ? bodyLines.slice(1) : bodyLines;
    const joined = contentLines.join('\n').trim();

    const audioMatch = joined.match(AUDIO_QUOTE_RE);
    if (audioMatch) {
      const ref = parseQuoteFileRef(audioMatch[1]);
      const span = audioMatch[2].replace(/\s*[–—-]\s*/g, ' – ');
      const dur = audioMatch[3]?.trim() || '';
      const fileHtml = ref.file
        ? `<button type="button" class="file-badge quote-card-file" data-ext="${escapeHtml(ref.ext || 'wav')}" data-kind="audio" data-path="${escapeHtml(ref.file)}" data-line="" title="${escapeHtml(ref.file)}">${escapeHtml(ref.label)}</button>`
        : `<span class="quote-card-file">${escapeHtml(ref.label)}</span>`;
      return `<blockquote class="quote-card is-audio" title="${escapeHtml(joined)}"><span class="quote-card-emblem" aria-hidden="true"><span class="quote-wave-bars"><i></i><i></i><i></i><i></i><i></i></span><span class="quote-reply-pip">${REPLY_ICON}</span></span><div class="quote-card-main"><div class="quote-card-top">${fileHtml}</div><div class="quote-card-sub"><span class="quote-mini-wave" aria-hidden="true"><i></i><i></i><i class="is-on"></i><i class="is-on"></i><i class="is-on"></i><i class="is-on"></i><i></i><i></i></span><span class="quote-card-span">${escapeHtml(span)}</span>${dur ? `<span class="quote-card-dot" aria-hidden="true">·</span><span class="quote-card-dur">${escapeHtml(dur)}</span>` : ''}</div></div></blockquote>`;
    }

    const cadMatch = joined.match(CAD_QUOTE_RE);
    if (cadMatch) {
      const fmt = cadMatch[1].trim();
      const ref = parseQuoteFileRef(cadMatch[2]);
      const detail = cadMatch[3].replace(/\s+\((?:yaw |2D zoom )[\s\S]+\)$/, '').trim();
      const fileHtml = ref.file
        ? `<button type="button" class="file-badge quote-card-file" data-ext="${escapeHtml(ref.ext || fmt.toLowerCase())}" data-kind="cad" data-path="${escapeHtml(ref.file)}" data-line="" title="${escapeHtml(ref.file)}">${escapeHtml(ref.label)}</button>`
        : `<span class="quote-card-file">${escapeHtml(ref.label)}</span>`;
      return `<blockquote class="quote-card is-cad" title="${escapeHtml(joined)}"><span class="quote-card-emblem" aria-hidden="true">${QUOTE_KIND_META.cad.icon}<span class="quote-reply-pip">${REPLY_ICON}</span></span><div class="quote-card-main"><div class="quote-card-top">${fileHtml}<span class="quote-card-tag">${escapeHtml(fmt)}</span></div><div class="quote-card-sub"><span class="quote-card-detail">${escapeHtml(detail)}</span></div></div></blockquote>`;
    }

    const mediaMatch = joined.match(/^(Image|Video|File):\s*(.+)$/i);
    if (mediaMatch && !joined.includes('\n')) {
      const mediaKind = mediaMatch[1].toLowerCase();
      const ref = parseQuoteFileRef(mediaMatch[2]);
      const displayName = ref.label || source || baseName(ref.file) || QUOTE_KIND_META[mediaKind].label;
      const metaLabel = `${QUOTE_KIND_META[mediaKind].label} · reply`;
      return `<blockquote class="quote-card is-reply is-media is-${mediaKind}" data-media-kind="${mediaKind}" data-path="${escapeHtml(ref.file)}" data-name="${escapeHtml(displayName)}" title="${escapeHtml(ref.file || displayName)}"><span class="quote-media-thumb" aria-hidden="true"><span class="quote-media-fallback">${QUOTE_KIND_META[mediaKind].icon}</span><span class="quote-reply-pip">${REPLY_ICON}</span></span><div class="quote-card-main"><div class="quote-card-top"><span class="quote-card-name">${escapeHtml(displayName)}</span></div><div class="quote-card-eyebrow"><span class="quote-card-meta-text">${escapeHtml(metaLabel)}</span></div></div></blockquote>`;
    }

    if (source || separateReplyBody) {
      return `<blockquote class="quote-card is-reply"><span class="quote-card-emblem is-reply-emblem" aria-hidden="true">${REPLY_ICON}</span><div class="quote-card-main"><div class="quote-card-eyebrow"><span>${escapeHtml(source || 'Quoted reply')}</span></div><div class="quote-card-body">${separateReplyBody ? '' : renderBlocks(contentLines.join('\n'), notes)}</div></div></blockquote>`;
    }
    return `<blockquote>${renderBlocks(bodyLines.join('\n'), notes)}</blockquote>`;
  }

  function renderBlocks(src, notes) {
    const lines = src.replace(/\r\n?/g, '\n').split('\n');
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      let m;
      if (!line.trim()) { i += 1; continue; }
      if ((m = line.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/))) { out.push(`<h${m[1].length}>${renderInline(m[2], notes)}</h${m[1].length}>`); i += 1; continue; }
      if (HR_RE.test(line)) { out.push('<hr>'); i += 1; continue; }
      if ((m = line.match(FOOTNOTE_RE))) { notes.defs.set(m[1], m[2]); i += 1; continue; }
      if ((m = line.match(MATH_OPEN_RE))) {
        const close = m[1] === '$$' ? '$$' : '\\]';
        const body = [];
        let rest = line.trim().slice(2);
        i += 1;
        while (!rest.includes(close) && i < lines.length) { body.push(rest); rest = lines[i]; i += 1; }
        body.push(rest.includes(close) ? rest.slice(0, rest.indexOf(close)) : rest);
        out.push(`<div class="math-block">${renderMath(body.join('\n'), true)}</div>`);
        continue;
      }
      if (/^\s*>/.test(line)) {
        const body = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ''));
        out.push(renderBlockquote(body, notes));
        continue;
      }
      if (isTableStart(line, lines[i + 1])) { const [html, next] = renderTable(lines, i, notes); out.push(html); i = next; continue; }
      if (LIST_RE.test(line)) { const [html, next] = renderList(lines, i, notes); out.push(html); i = next; continue; }
      if (STANDALONE_IMAGE_RE.test(line)) {
        const cards = [];
        let j = i;
        while (j < lines.length) {
          if (!lines[j].trim()) { j += 1; continue; }
          const im = lines[j].match(STANDALONE_IMAGE_RE);
          if (!im) break;
          const parsed = parseLocalImageRef((im[2] || im[3] || '').trim());
          if (!parsed) break;
          cards.push(chatImageCardHtml({ file: parsed.file, ext: parsed.ext, label: im[1].trim() || parsed.base, explicit: true }));
          j += 1;
        }
        if (cards.length) {
          out.push(`<div class="chat-image-grid" data-inline-images="explicit" data-count="${cards.length}">${cards.join('')}</div>`);
          i = j;
          continue;
        }
      }
      // Paragraph: single newlines stay line breaks, as in any chat.
      const para = [];
      while (i < lines.length && lines[i].trim() && (!para.length || !startsBlock(lines[i], lines[i + 1]))) para.push(lines[i++].trim());
      const html = para.map((text) => renderInline(text, notes)).join('<br>');
      out.push(/^<details/i.test(html) ? html : `<p>${html}</p>`);
    }
    return out.join('');
  }

  function appendMarkdownHtml(frag, segment, notes) {
    if (!segment.trim()) return;
    const wrapper = document.createElement('div');
    wrapper.innerHTML = renderBlocks(segment, notes);
    while (wrapper.firstChild) frag.appendChild(wrapper.firstChild);
  }

  // ---------- Syntax colouring: Shiki (media/vendor/shiki) with the editor's own theme ----------
  // The host sends the active colour theme as { type: 'editorTheme' }. Until both
  // it and the grammar bundle are ready, code stays plain text; then every block
  // on screen is coloured. Results are cached, so streaming re-renders stay cheap.
  let highlighter = null;
  let editorTheme = null;
  let editorThemeName = null;
  let themeVersion = 0;
  const highlightCache = new Map();
  const toolViews = new Set(); // tool output views holding Shiki colours, repainted when the theme changes
  const HIGHLIGHT_BUDGET = 2 * 1024 * 1024;
  let highlightBytes = 0;
  let highlighterLoading = null;
  let themeApplying = Promise.resolve();
  const observedCode = new Set();
  const codeVisibility = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) if (isIntersecting) {
      codeVisibility.unobserve(target); observedCode.delete(target);
      if (!document.hidden) void ensureHighlighter().then(() => { if (target.isConnected && !document.hidden) highlightInto(target); });
    }
  }, { rootMargin: '160px' });
  let codeFrame = 0;
  new MutationObserver(records => {
    if (!observedCode.size || !records.some(record => record.removedNodes.length)) return;
    for (const el of observedCode) if (!el.isConnected) { codeVisibility.unobserve(el); observedCode.delete(el); }
  }).observe(document.body, { childList: true, subtree: true });
  function queueCode(codeEl) {
    if (codeEl.textContent.length > 100000) return;
    observedCode.add(codeEl);
    if (codeFrame) return;
    codeFrame = requestAnimationFrame(() => {
      codeFrame = 0;
      for (const el of observedCode) {
        if (!el.isConnected) { codeVisibility.unobserve(el); observedCode.delete(el); }
        else if (!document.hidden) codeVisibility.observe(el);
      }
    });
  }
  function ensureHighlighter() {
    if (highlighterLoading) return highlighterLoading;
    highlighterLoading = (async () => {
      if (!window.createCodeHighlighter) await new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = window.SHIKI_URI;
        script.onload = resolve; script.onerror = reject;
        document.head.append(script);
      });
      highlighter = await window.createCodeHighlighter();
      await applyEditorTheme();
    })().catch(() => { highlighterLoading = null; });
    return highlighterLoading;
  }
  const FONT_STYLE = [[1, 'font-style:italic'], [2, 'font-weight:600'], [4, 'text-decoration:underline']];

  // The coloured HTML for `code` (one string, lines joined by a newline), or null while Shiki or the theme isn't ready or the language is unknown.
  function highlightHtml(code, lang, complete) {
    if (!highlighter || !editorThemeName || !lang) return null;
    if (code.length > 100000) return null; // very large blocks remain readable without blocking the UI
    const key = `${lang}\u0000${code}`;
    let html = highlightCache.get(key);
    if (html === undefined) {
      try {
        html = highlighter.codeToTokensBase(code, { lang, theme: editorThemeName })
          .map((line) => line.map((token) => {
            const style = [token.color && `color:${token.color}`, ...FONT_STYLE.filter(([bit]) => token.fontStyle > 0 && token.fontStyle & bit).map(([, css]) => css)].filter(Boolean).join(';');
            return style ? `<span style="${style}">${escapeHtml(token.content)}</span>` : escapeHtml(token.content);
          }).join(''))
          .join('\n');
      } catch { html = null; } // a language not in the bundle stays plain
      const bytes = 2 * (key.length + (html?.length || 0));
      if (complete && bytes <= HIGHLIGHT_BUDGET) {
        while (highlightCache.size && (highlightBytes + bytes > HIGHLIGHT_BUDGET || highlightCache.size >= 300)) {
          const oldest = highlightCache.keys().next().value;
          highlightBytes -= 2 * (oldest.length + (highlightCache.get(oldest)?.length || 0));
          highlightCache.delete(oldest);
        }
        highlightCache.set(key, html); highlightBytes += bytes;
      }
    }
    return html;
  }
  function highlightInto(codeEl) {
    const html = highlightHtml(codeEl.textContent, codeEl.dataset.lang, codeEl.dataset.complete === 'true');
    if (html) codeEl.innerHTML = html;
  }

  let themeSeq = 0;
  let lastSyntaxSig = '';
  function applyEditorTheme() {
    if (!highlighter) return Promise.resolve();
    const isLight = document.body.classList.contains('vscode-light') || document.body.classList.contains('vscode-high-contrast-light');
    const base = editorTheme && Array.isArray(editorTheme.tokenColors) && editorTheme.tokenColors.length
      ? editorTheme
      : window.themePalette?.fallbackSyntaxTheme?.(isLight);
    if (!base) return Promise.resolve();
    const codeBg = getComputedStyle(document.body).getPropertyValue('--code-bg').trim();
    const theme = window.themePalette?.tuneSyntaxTheme?.(base, codeBg) || base;
    const sig = JSON.stringify([theme.type, theme.fg, codeBg, theme.tokenColors]);
    if (sig === lastSyntaxSig && editorThemeName) return themeApplying;
    const seq = ++themeSeq;
    themeApplying = themeApplying.catch(() => {}).then(async () => {
      if (seq !== themeSeq) return;
      const previous = editorThemeName;
      const name = `editor-${++themeVersion}`;
      // This bundled Shiki has no unloadTheme API. Replacing and disposing its
      // context releases old theme/grammar state instead of retaining each theme.
      const next = previous ? await window.createCodeHighlighter() : highlighter;
      try { await next.loadTheme({ ...theme, name }); }
      catch (error) { if (next !== highlighter) next.dispose(); throw error; }
      if (next !== highlighter) { highlighter.dispose(); highlighter = next; }
      editorThemeName = name;
      lastSyntaxSig = sig;
      highlightCache.clear(); highlightBytes = 0;
      for (const view of toolViews) { if (view.isConnected) view.paint(); else toolViews.delete(view); }
      document.querySelectorAll('.code-block code[data-lang]').forEach(codeEl => {
        codeEl.textContent = codeEl.textContent; queueCode(codeEl);
      });
    });
    return themeApplying;
  }
  window.addEventListener('clanker-theme-changed', () => {
    if (highlighter) void applyEditorTheme().catch(() => {});
  });
  document.addEventListener('visibilitychange', () => {
    refreshAgents();
    if (document.hidden) return;
    if (!agentsModal.el.hidden && shownAgentId) showAgent(shownAgentId);
    if (!historyModal.el.hidden) renderHistory(historySessions);
    document.querySelectorAll('.code-block code[data-lang]').forEach(queueCode);
  });

  function buildCodeBlock(lang, code, complete = true) {
    const block = document.createElement('div');
    block.className = 'code-block';

    const header = document.createElement('div');
    header.className = 'code-block-header';
    const langSpan = document.createElement('span');
    langSpan.textContent = lang || 'text';
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'copy-btn';
    copyBtn.innerHTML = COPY_ICON;
    copyBtn.title = 'Copy code';
    copyBtn.setAttribute('aria-label', 'Copy code');
    copyBtn.addEventListener('click', () => {
      const done = () => {
        copyBtn.innerHTML = CHECK_ICON;
        copyBtn.classList.add('copied');
        copyBtn.title = 'Copied';
        setTimeout(() => {
          copyBtn.innerHTML = COPY_ICON;
          copyBtn.classList.remove('copied');
          copyBtn.title = 'Copy code';
        }, 1400);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(code).then(done).catch(() => {});
      }
    });
    header.append(langSpan, copyBtn);

    const pre = document.createElement('pre');
    const codeEl = document.createElement('code');
    codeEl.textContent = code;
    if (lang) { codeEl.dataset.lang = lang.toLowerCase(); codeEl.dataset.complete = String(complete); queueCode(codeEl); }
    pre.appendChild(codeEl);

    block.append(header, pre);
    return block;
  }

  function buildMessageBody(text) {
    const frag = document.createDocumentFragment();
    const notes = { prefix: Math.random().toString(36).slice(2, 7), order: [], defs: new Map() };
    // An unclosed fence (still streaming) runs to the end as code instead of flashing raw backticks.
    const fenceRe = /```([^\n`]*)\n?([\s\S]*?)(?:```|$)/g;
    let lastIndex = 0;
    let match;
    while ((match = fenceRe.exec(text)) && match[0]) {
      if (match.index > lastIndex) appendMarkdownHtml(frag, text.slice(lastIndex, match.index), notes);
      frag.appendChild(buildCodeBlock(match[1].trim().split(/\s+/)[0], match[2].replace(/\n$/, ''), match[0].endsWith('```')));
      lastIndex = fenceRe.lastIndex;
    }
    if (lastIndex < text.length) appendMarkdownHtml(frag, text.slice(lastIndex), notes);
    if (notes.defs.size) {
      const ids = [...notes.order, ...[...notes.defs.keys()].filter((id) => !notes.order.includes(id))];
      const section = document.createElement('section');
      section.className = 'footnotes';
      section.innerHTML = `<ol>${ids.filter((id) => notes.defs.has(id)).map((id) => `<li id="fn-${notes.prefix}-${escapeHtml(id)}">${renderInline(notes.defs.get(id), notes)}</li>`).join('')}</ol>`;
      frag.appendChild(section);
    }
    return frag;
  }
  if (window.attachmentDocs) window.attachmentDocs.renderMarkdown = (text) => buildMessageBody(text);

  // ---------- Agents viewer: Claude's subagents, apart from the reply ----------
  // The engine tags every subagent message with the call that spawned it; they collect here
  // instead of in the transcript. The robot chip counts the ones still working; its sheet
  // shows each one's task, reply and steps, and how long ago it last did anything.
  const AGENT_QUIET_MS = 90000; // a working agent silent this long reads as "quiet", worth a look
  const AGENT_STATUS = { running: 'Working', background: 'Working in the background', done: 'Done', failed: 'Failed', stopped: 'Stopped', ended: 'Ended with the session' };
  const agentsBtn = document.getElementById('agentsBtn');
  const agentsModal = createModal('agentsModal', 'Agents');
  agentsModal.body.classList.add('agents-body');
  agentsModal.body.innerHTML = '<div class="agents-tabs" role="tablist" aria-label="Agents"></div><div class="agents-pane" role="tabpanel"></div>';
  const agentTabs = agentsModal.body.querySelector('.agents-tabs');
  const agentPane = agentsModal.body.querySelector('.agents-pane');
  stepObserver.observe(agentPane, STEP_OBSERVE);
  agentPane.addEventListener('click', (event) => {
    const strip = event.target.closest?.('.step-strip');
    if (!strip) return;
    const open = strip.classList.toggle('is-open');
    strip.setAttribute('aria-expanded', String(open));
    const first = strip.nextElementSibling;
    if (first) { if (open) openStepRuns.add(first); else openStepRuns.delete(first); }
  });
  const isLegacyBridgeResultDelta = (event) => event?.type === 'delta'
    && /^(?:done|failed|cancelled)(?::[^\n]*)?\nResult:\s+\S+result\.md\s*$/i.test(String(event.text || '').trim());
  const subagents = new Map(); // tool_use id -> { id, description, subagentType, status, lastAt, events }
  let shownAgentId = null;
  let agentLog = null; // the shown agent's log: { el, bubble, cards }
  let agentsTicker = null;

  const AGENT_SHORT_STATUS = { running: 'Running', background: 'Background', quiet: 'Quiet', done: 'Done', failed: 'Failed', stopped: 'Stopped', ended: 'Ended' };
  const agentWorking = (agent) => agent.status === 'running' || agent.status === 'background';
  function sinceText(ms) {
    const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
    return s < 5 ? 'just now' : s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s / 60)}m ago` : `${Math.floor(s / 3600)}h ago`;
  }
  function compactSince(ms) {
    const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
    if (s < 5) return 'now';
    if (s < 60) return `${s}s`;
    if (s < 3600) { const m = Math.floor(s / 60), r = s % 60; return r ? `${m}m ${r}s` : `${m}m`; }
    return `${Math.floor(s / 3600)}h`;
  }
  function agentState(agent) {
    if (!agentWorking(agent)) {
      return {
        cls: `is-${agent.status}`,
        short: AGENT_SHORT_STATUS[agent.status] || agent.status,
        ago: agent.lastAt ? sinceText(agent.lastAt) : '',
        text: [AGENT_STATUS[agent.status], agent.lastAt && sinceText(agent.lastAt)].filter(Boolean).join(' · '),
      };
    }
    const quiet = agent.lastAt && Date.now() - agent.lastAt > AGENT_QUIET_MS;
    const key = quiet ? 'quiet' : agent.status;
    return {
      cls: quiet ? 'is-quiet' : 'is-running',
      short: AGENT_SHORT_STATUS[key] || 'Running',
      ago: agent.lastAt ? compactSince(agent.lastAt) : '',
      text: [AGENT_STATUS[agent.status], agent.lastAt && ('last activity ' + sinceText(agent.lastAt))].filter(Boolean).join(' · '),
    };
  }
  // Its description, else the first line of its task (agents replayed without a start event).
  function agentName(agent) {
    const task = agent.events.find((e) => e.type === 'task')?.text || '';
    return agent.description || task.split('\n').find((line) => line.trim())?.trim().slice(0, 80) || agent.subagentType;
  }
  function agentModelLabel(agent) {
    const id = String(agent.model || '').trim();
    if (!id) return '';
    const option = availableModels.find((o) => o.agent === agent.provider && (o.model === id || o.id === id)) || availableModels.find((o) => o.model === id);
    const label = option
      ? option.label.replace(new RegExp(`\\s+${option.effort || '$^'}$`, 'i'), '')
      : id.replace(/-\d{8}$/, '').split(/[-_\s]+/).reduce((parts, token) => {
        if (/^\d+$/.test(token) && /\d$/.test(parts.at(-1) || '')) parts[parts.length - 1] += `.${token}`;
        else parts.push(/^gpt$/i.test(token) ? 'GPT' : token.charAt(0).toUpperCase() + token.slice(1));
        return parts;
      }, []).join(' ');
    const effort = agent.effort ? agent.effort.charAt(0).toUpperCase() + agent.effort.slice(1) : '';
    return [label, effort].filter(Boolean).join(' ');
  }
  // Claude Code wraps an Agent result in harness notes and a hand-back frame, indents the report, and appends a resume id
  // and token usage. Only the report is the answer; left indented it would render as one code block.
  function agentAnswer(text) {
    let report = String(text || '');
    const frame = report.indexOf('[Subagent hand-back]');
    const start = frame < 0 ? -1 : report.indexOf('\n', report.indexOf('The report follows:', frame));
    if (start >= 0) report = report.slice(start + 1);
    report = report.replace(/<tools-used-before-summary>[\s\S]*?<\/tools-used-before-summary>/gi, '').replace(/^[ \t]*\[Harness note[^\n]*$/gim, '')
      .replace(/<usage>[\s\S]*?<\/usage>/gi, '').replace(/^[ \t]*agentId:.*$/gim, '');
    const lines = report.split('\n');
    const indent = Math.min(...lines.filter((line) => line.trim()).map((line) => /^ */.exec(line)[0].length));
    if (indent > 0 && Number.isFinite(indent)) report = lines.map((line) => line.slice(Math.min(indent, /^ */.exec(line)[0].length))).join('\n');
    return report.trim();
  }
  function addAgentAnswer(agent, output, error = false) {
    const answer = agentAnswer(output);
    const said = agent.events.filter((e) => e.type === 'delta').map((e) => e.text.trim()).join('\n\n');
    if (answer && answer !== said && !agent.events.some((e) => e.type === 'result')) pushAgentEvent(agent, { type: 'result', text: answer, error });
  }
  // A finished agent restored after a reload lacks its answer and model; the host finds both in what was saved.
  const agentDetailsAsked = new Set();
  function askAgentDetails(agent) {
    if (agentWorking(agent) || agentDetailsAsked.has(agent.id) || (agent.model && agent.events.some((e) => e.type === 'result'))) return;
    agentDetailsAsked.add(agent.id);
    vscode.postMessage({ type: 'requestSubagentDetails', chatId: currentChatId, id: agent.id });
  }
  function applyAgentDetails(message) {
    const agent = message.chatId === currentChatId && subagents.get(message.id);
    if (!agent) return;
    if (message.model && !agent.model) agent.model = message.model;
    if (message.output) addAgentAnswer(agent, message.output);
    saveAgents();
    if (!agentsModal.el.hidden && shownAgentId === agent.id) showAgent(agent.id);
  }
  function agentFor(id, at) {
    if (!subagents.has(id)) subagents.set(id, { id, provider: 'claude', description: '', subagentType: 'agent', status: 'running', lastAt: at, events: [] });
    return subagents.get(id);
  }

  function applySubagent(message) {
    if (message.type === 'subagent_settle') { settleAgents(message.interrupted, message.at); return; } // a replayed turn end
    if (message.type === 'subagent_status' && !subagents.has(message.id)) return; // a status for an id no start event opened is not an agent
    const at = Number.isFinite(message.at) ? message.at : message.external ? null : Date.now();
    const agent = agentFor(message.id, at);
    if (message.agent) agent.provider = message.agent;
    if (message.model) agent.model = message.model;
    if (message.effort) agent.effort = message.effort;
    if (message.external) agent.external = true;
    if (message.type === 'subagent_start') {
      agent.launchedAt = message.launchedAt ?? at;
      agent.lastAt = at;
      Object.assign(agent, { description: message.description, subagentType: message.subagentType, status: 'running' });
      if (message.prompt && !agent.events.some((e) => e.type === 'task')) pushAgentEvent(agent, { type: 'task', text: message.prompt });
      if (!restoringHistory && isImageGenSubagent(message.subagentType, message.description)) {
        startImageGen(`subagent:${message.id}`, { agent: message.agent || turnRoutedAgent, label: imageGenTitle(message.prompt || message.description) });
      }
    } else if (message.type === 'subagent_event') {
      const ev = message.event;
      if (!ev || isLegacyBridgeResultDelta(ev)) { refreshAgents(); return; }
      if (ev.type === 'task' && agent.events.some((e) => e.type === 'task')) { refreshAgents(); return; }
      if (ev.type === 'thought' && ev.text && agent.events.some((e) => e.type === 'thought' && e.text === ev.text)) { refreshAgents(); return; }
      if (ev.type === 'tool_start' && ev.toolId && agent.events.some((e) => e.type === 'tool_start' && e.toolId === ev.toolId)) { refreshAgents(); return; }
      if (ev.type === 'tool_end' && ev.toolId && agent.events.some((e) => e.type === 'tool_end' && e.toolId === ev.toolId)) { refreshAgents(); return; }
      if (at && at > (agent.lastAt || 0)) agent.lastAt = at;
      pushAgentEvent(agent, ev);
      if (liveImageGens.has(`subagent:${message.id}`)) {
        noteImageGenPath(`subagent:${message.id}`, ev?.output || ev?.text || ev?.file || '');
      }
    } else if (message.type === 'subagent_end') {
      const wasWorking = agentWorking(agent);
      if (at) agent.lastAt = at;
      agent.status = message.launched ? 'background' : message.error ? 'failed' : 'done';
      if (message.durationMs > 0) agent.durationMs = message.durationMs;
      if (!message.launched) addAgentAnswer(agent, message.output, Boolean(message.error));
      if (!message.launched && wasWorking && !agentsModal.el.hidden && shownAgentId === agent.id) showAgent(agent.id);
      if (!message.launched && liveImageGens.has(`subagent:${message.id}`)) {
        const key = `subagent:${message.id}`;
        const file = extractGeneratedImagePath(message.output) || liveImageGens.get(key)?.latestPath || '';
        if (message.error && !file) resolveImageGen(key, { error: true });
        else if (file) resolveImageGen(key, { file });
      }
    } else if (message.type === 'subagent_status') {
      const wasWorking = agentWorking(agent);
      const settled = { background: 'background', completed: 'done', failed: 'failed', stopped: 'stopped', killed: 'stopped', ended: 'ended' }[message.status];
      if (settled) {
        agent.status = settled;
        if (at) agent.lastAt = at;
      }
      if (settled && settled !== 'background' && wasWorking && !agentsModal.el.hidden && shownAgentId === agent.id) showAgent(agent.id);
      if (settled && settled !== 'background' && liveImageGens.has(`subagent:${message.id}`)) {
        const key = `subagent:${message.id}`;
        const entry = liveImageGens.get(key);
        const file = entry?.latestPath || extractGeneratedImagePath(message.summary);
        if (settled === 'done' && file) resolveImageGen(key, { file });
        else if (settled === 'failed' && !file) resolveImageGen(key, { error: true });
        else if (settled !== 'done') removeImageGen(key);
      }
    }
    refreshAgents();
    saveAgents();
  }
  function pushAgentEvent(agent, event) {
    agent.events.push(event);
    agent.eventBytes = (agent.eventBytes || 0) + JSON.stringify(event).length * 2;
    let trimmed = false;
    while (agent.events.length && (agent.events.length > 300 || agent.eventBytes > 256 * 1024)) {
      agent.eventBytes -= JSON.stringify(agent.events.shift()).length * 2;
      trimmed = true;
    }
    let total = [...subagents.values()].reduce((bytes, item) => bytes + (item.eventBytes || 0), 0);
    for (const item of subagents.values()) while (item.events.length && total > 2 * 1024 * 1024) {
      const bytes = JSON.stringify(item.events.shift()).length * 2;
      item.eventBytes -= bytes; total -= bytes;
      if (item.id === shownAgentId) trimmed = true;
    }
    if (!agentsModal.el.hidden && !document.hidden) {
      if (trimmed && shownAgentId) showAgent(shownAgentId);
      else if (agent.id === shownAgentId) renderAgentEvent(event, true);
    }
  }
  // A turn that ends takes its foreground agents with it; background ones keep going.
  function settleAgents(interrupted, at = Date.now()) {
    for (const agent of subagents.values()) {
      if (agent.status !== 'running' || agent.external) continue;
      agent.status = interrupted ? 'stopped' : 'done';
      if (at) agent.lastAt = at;
    }
    refreshAgents();
    saveAgents();
  }
  function resetAgents() {
    subagents.clear();
    shownAgentId = null;
    delete agentTabs.dataset.shown;
    agentLog = null;
    agentPane.textContent = '';
    closeModal(agentsModal.el);
    refreshAgents();
  }

  // The host keeps subagent events in memory only, so a window reload used to hide the chip and
  // lose the history. Each chat's agents are also kept in the webview state and restored with the chat.
  const AGENT_SAVED_CHATS = 6;
  const AGENT_SAVED_EVENTS = 150;
  let agentsSaveTimer = null;
  function saveAgents() {
    if (agentsSaveTimer || !currentChatId || !subagents.size) return;
    agentsSaveTimer = setTimeout(() => {
      agentsSaveTimer = null;
      try {
        const state = vscode.getState() || {};
        const saved = { ...(state.agents || {}) };
        delete saved[currentChatId]; // re-added last, so it counts as the most recent
        saved[currentChatId] = [...subagents.values()].map((agent) => ({ ...agent, events: agent.events.slice(-AGENT_SAVED_EVENTS) }));
        for (const id of Object.keys(saved).slice(0, -AGENT_SAVED_CHATS)) delete saved[id];
        while (Object.keys(saved).length && JSON.stringify(saved).length * 2 > 2 * 1024 * 1024) delete saved[Object.keys(saved)[0]];
        vscode.setState({ ...state, agents: saved });
      } catch {}
    }, 800);
  }
  // Whatever was still working when the window went away has ended with it.
  function restoreAgents() {
    let saved;
    try { saved = vscode.getState()?.agents?.[currentChatId]; } catch {}
    for (const agent of saved || []) {
      const events = [];
      const restored = { ...agent, events, eventBytes: 0, status: agentWorking(agent) ? 'ended' : agent.status };
      for (const event of agent.events || []) {
        if (isLegacyBridgeResultDelta(event)) continue;
        events.push(event); restored.eventBytes += JSON.stringify(event).length * 2;
        while (events.length && (events.length > 300 || restored.eventBytes > 256 * 1024)) restored.eventBytes -= JSON.stringify(events.shift()).length * 2;
      }
      subagents.set(agent.id, restored);
    }
    if (subagents.size) refreshAgents();
  }

  function refreshAgents() {
    const all = [...subagents.values()];
    const working = all.filter(agentWorking);
    agentsBtn.hidden = !all.length;
    agentsBtn.classList.toggle('is-idle', !working.length);
    agentsBtn.classList.toggle('is-quiet', working.some((agent) => agentState(agent).cls === 'is-quiet'));
    agentsBtn.querySelector('.agents-chip-count').textContent = String(working.length || all.length);
    const label = working.length ? `${working.length} ${working.length === 1 ? 'agent' : 'agents'} working` : `${all.length} ${all.length === 1 ? 'agent' : 'agents'} finished`;
    agentsBtn.title = `${label}: click to watch`;
    agentsBtn.setAttribute('aria-label', label);
    const done = all.length - working.length;
    agentsModal.count.textContent = !all.length ? '' : working.length && done ? `${working.length} running · ${done} done` : working.length ? `${working.length} running` : `${done} done`;
    // The "last activity" clocks tick while anything works or the sheet is open.
    const tick = !document.hidden && !agentsModal.el.hidden;
    if (tick && !agentsTicker) agentsTicker = setInterval(refreshAgents, 1000);
    if (!tick && agentsTicker) { clearInterval(agentsTicker); agentsTicker = null; }
    if (!agentsModal.el.hidden && !document.hidden) renderAgentTabs();
  }

  // Five robot characters in the 16px line style. An agent's robot steps through the set by its
  // order (offset by the first agent's id), so up to five agents never share one; its colour is a
  // shade of its provider's (Claude orange, Antigravity blue, Codex purple), one shade per sibling.
  const BOTS = [
    '<rect x="3" y="5" width="10" height="8" rx="2.5"/><path d="M8 5V2.75M1.75 8.25v2M14.25 8.25v2"/><circle cx="8" cy="2.25" r="0.9" fill="currentColor"/><circle cx="6.1" cy="8.75" r="1" fill="currentColor"/><circle cx="9.9" cy="8.75" r="1" fill="currentColor"/>',
    '<rect x="2.5" y="4.5" width="11" height="8.5" rx="4"/><path d="M8 4.5V2M6 2h4"/><circle cx="8" cy="8.75" r="2.1"/><circle cx="8" cy="8.75" r="0.8" fill="currentColor"/>',
    '<path d="M3 13V9a5 5 0 0 1 10 0v4z"/><path d="M5.5 4.2 4.5 2M10.5 4.2 11.5 2M6.5 11.2h3"/><circle cx="6" cy="8.6" r="0.95" fill="currentColor"/><circle cx="10" cy="8.6" r="0.95" fill="currentColor"/>',
    '<rect x="3.5" y="4" width="9" height="9" rx="1.5"/><rect x="5" y="6" width="6" height="2.4" rx="1.2"/><path d="M8 4V2M6 10.5v1.75M8 10.5v1.75M10 10.5v1.75"/>',
    '<circle cx="8" cy="8.75" r="5.25"/><path d="M8 3.5V1.75M6 7.5v2M10 7.5v2M6.6 11.5q1.4 0.9 2.8 0"/>',
  ];
  const BOT_HUES = { claude: 24, gemini: 212, codex: 268 };
  const BOT_SHADES = [[0, 90, 60], [-8, 85, 72], [8, 95, 50], [-14, 80, 80], [14, 100, 66]]; // hue shift, saturation, lightness
  function paintBot(el, agent, stateCls) {
    const all = [...subagents.values()];
    const seed = [...String(all[0].id)].reduce((sum, ch) => sum + ch.charCodeAt(0), 0);
    const index = (all.indexOf(agent) * 3 + seed) % BOTS.length;
    const [shift, sat, light] = BOT_SHADES[all.filter((a) => a.provider === agent.provider).indexOf(agent) % BOT_SHADES.length];
    const color = `hsl(${(BOT_HUES[agent.provider] ?? BOT_HUES.claude) + shift} ${sat}% ${light}%)`;
    // Swapped only when it changes, so the running bob isn't restarted by the once-a-second refresh.
    if (el.dataset.bot !== String(index)) { el.dataset.bot = index; el.innerHTML = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${BOTS[index]}</svg>`; }
    el.className = `agents-bot ${stateCls}`;
    el.style.setProperty('--bot', color);
    return color;
  }

  function paintAgentMark(el, agent, stateCls) {
    const provider = agent.provider || 'claude';
    const logo = window.AGENT_ICONS?.[provider];
    if (logo) {
      if (el.dataset.provider !== provider) { el.dataset.provider = provider; el.innerHTML = logo; }
      el.className = `agents-mark ${stateCls}`;
      el.dataset.agent = provider;
      return;
    }
    paintBot(el, agent, stateCls);
  }

  // Tabs run newest activity first (ties: newest agent first), so the latest one is never off-screen.
  const agentsByRecent = () => [...subagents.values()].reverse().sort((a, b) => b.lastAt - a.lastAt);

  function agentLaunchGroups() {
    const groups = [];
    const latestByTopic = new Map();
    // shortcut: infer a launch burst from recorded start times until launchers expose explicit batch IDs.
    for (const agent of [...subagents.values()].sort((a, b) => (a.launchedAt || 0) - (b.launchedAt || 0))) {
      const name = agentName(agent);
      const council = /(?:^|[-_ ])council(?:$|[-_ ])/i.test(name);
      const topic = council ? name.replace(/[-_ ](?:claude|codex|gemini|neon|copilot|grok)(?:-\d+)?$/i, '').toLowerCase() : '';
      const key = JSON.stringify([Boolean(agent.external), topic]);
      const match = latestByTopic.get(key);
      if (agent.launchedAt && match?.at && agent.launchedAt - match.at <= 30_000) {
        match.agents.push(agent);
        match.recent = Math.max(match.recent, agent.lastAt || 0);
      } else {
        const group = { at: agent.launchedAt, recent: agent.lastAt || 0, council, agents: [agent] };
        groups.push(group);
        latestByTopic.set(key, group);
      }
    }
    return groups.reverse().sort((a, b) => b.recent - a.recent);
  }

  agentTabs.addEventListener('wheel', (event) => {
    if (event.deltaX || !event.deltaY || agentTabs.scrollHeight > agentTabs.clientHeight + 2) return;
    agentTabs.scrollLeft += event.deltaY;
    event.preventDefault();
  }, { passive: false });

  agentTabs.addEventListener('keydown', (event) => {
    const items = [...agentTabs.querySelectorAll('.agents-tab')];
    const index = items.indexOf(document.activeElement);
    if (index < 0 || !items.length) return;
    let next;
    if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    else if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = (index + 1) % items.length;
    else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = (index - 1 + items.length) % items.length;
    else return;
    event.preventDefault();
    items[next].click();
    items[next].focus({ preventScroll: true });
  });

  function renderAgentTabs() {
    const groups = agentLaunchGroups();
    const all = groups.flatMap(group => group.agents);
    const signature = JSON.stringify(groups.map(group => group.agents.map(agent => agent.id)));
    if (agentTabs.dataset.launchGroups !== signature) {
      const previousTabs = new Map([...agentTabs.querySelectorAll('.agents-tab')].map(tab => [tab.dataset.id, tab]));
      const focused = agentTabs.contains(document.activeElement) ? document.activeElement : null;
      const scrollTop = agentTabs.scrollTop, scrollLeft = agentTabs.scrollLeft;
      const nodes = [];
      for (const [index, group] of groups.entries()) {
        const grouped = group.agents.length > 1;
        const labelId = 'agents-launch-label-' + index;
        if (grouped) {
          const label = document.createElement('span');
          label.className = 'agents-launch-label';
          label.id = labelId;
          label.textContent = `${group.council ? 'Council' : 'Launched together'} · ${group.agents.length}`;
          nodes.push(label);
        }
        for (const agent of group.agents) {
          let tab = previousTabs.get(agent.id);
          if (!tab) {
            tab = document.createElement('button');
            tab.type = 'button';
            tab.className = 'agents-tab';
            tab.setAttribute('role', 'tab');
            tab.dataset.id = agent.id;
            tab.innerHTML = '<span class="agents-mark"></span><span class="agents-tab-name"></span><span class="agents-tab-meta"><span class="agents-st"></span><span class="agents-tab-ago"></span></span>';
            tab.addEventListener('click', () => showAgent(tab.dataset.id));
          }
          tab.classList.toggle('is-launch-member', grouped);
          tab.classList.toggle('is-launch-last', grouped && agent === group.agents.at(-1));
          if (grouped) tab.setAttribute('aria-describedby', labelId); else tab.removeAttribute('aria-describedby');
          nodes.push(tab);
        }
      }
      agentTabs.replaceChildren(...nodes);
      agentTabs.dataset.launchGroups = signature;
      focused?.focus({ preventScroll: true });
      agentTabs.scrollTop = scrollTop;
      agentTabs.scrollLeft = scrollLeft;
    }
    [...agentTabs.querySelectorAll('.agents-tab')].forEach((tab, index) => {
      const agent = all[index];
      const state = agentState(agent);
      const selected = agent.id === shownAgentId;
      tab.dataset.id = agent.id;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      if (selected && agentTabs.dataset.shown !== agent.id) { agentTabs.dataset.shown = agent.id; tab.scrollIntoView({ inline: 'nearest', block: 'nearest' }); }
      tab.title = [agentName(agent), state.text, agent.lastAt && new Date(agent.lastAt).toLocaleString()].filter(Boolean).join('\n');
      paintAgentMark(tab.querySelector('.agents-mark'), agent, state.cls);
      tab.querySelector('.agents-tab-name').textContent = agentName(agent);
      const st = tab.querySelector('.agents-st');
      st.className = `agents-st ${state.cls}`;
      st.textContent = state.short;
      tab.querySelector('.agents-tab-ago').textContent = state.ago ? ' · ' + state.ago : '';
    });
    const shown = subagents.get(shownAgentId);
    const head = agentPane.querySelector('.agents-head');
    if (shown && head) {
      const state = agentState(shown);
      const statusEl = head.querySelector('.agents-status');
      statusEl.className = `agents-status agents-st ${state.cls}`;
      statusEl.textContent = state.text;
      const steps = shown.events.filter((e) => e.type === 'tool_start').length;
      head.querySelector('.agents-steps').textContent = `${steps} ${steps === 1 ? 'step' : 'steps'}`;
      paintAgentModel(head.querySelector('.agents-model'), shown);
    }
  }
  function paintAgentModel(el, agent) {
    const label = agentModelLabel(agent);
    if (el.dataset.label === label) return;
    el.dataset.label = label;
    el.hidden = !label;
    el.innerHTML = label ? `${window.AGENT_ICONS?.[agent.provider] || ''}<span>${escapeHtml(label)}</span>` : '';
    el.dataset.agent = agent.provider || '';
    el.title = label ? `Model: ${label}` : '';
  }

  function showAgent(id) {
    const agent = subagents.get(id);
    if (!agent) return;
    const prevId = shownAgentId;
    const switched = Boolean(prevId && prevId !== id && !agentsModal.el.hidden);
    let tabDir = 1;
    if (switched) {
      const order = agentLaunchGroups().flatMap(group => group.agents.map(item => item.id));
      const prevIdx = order.indexOf(prevId);
      const nextIdx = order.indexOf(id);
      if (prevIdx >= 0 && nextIdx >= 0 && nextIdx < prevIdx) tabDir = -1;
    }
    shownAgentId = id;
    askAgentDetails(agent);
    agentPane.textContent = '';
    const detailHead = document.createElement('div');
    detailHead.className = 'agents-detail-head';
    const title = document.createElement('h3');
    title.className = 'agents-title';
    title.textContent = agentName(agent);
    const head = document.createElement('div');
    head.className = 'agents-head';
    head.innerHTML = '<span class="agents-status agents-st"></span><span class="agents-model"></span><span class="agents-type"></span><span class="agents-steps"></span>';
    const name = agentName(agent);
    const typeEl = head.querySelector('.agents-type');
    typeEl.textContent = agent.subagentType !== name ? agent.subagentType : '';
    typeEl.hidden = !typeEl.textContent;
    paintAgentModel(head.querySelector('.agents-model'), agent);
    detailHead.append(title, head);
    const log = document.createElement('div');
    log.className = 'agents-log';
    const turn = document.createElement('div');
    turn.className = `turn agents-turn${agentWorking(agent) ? '' : ' is-done'}`;
    turn.dataset.agent = agent.provider || 'claude';
    log.appendChild(turn);
    const syncScroll = () => agentsModal.el.classList.toggle('is-scrolled', log.scrollTop > 4 || agentTabs.scrollTop > 4);
    log.addEventListener('scroll', syncScroll, { passive: true });
    agentPane.append(detailHead, log);
    agentLog = { el: log, turn, bubble: null, cards: new Map(), task: null };
    for (const event of agent.events) renderAgentEvent(event, false);
    if (!agentWorking(agent)) {
      foldSteps(turn);
      if (agent.durationMs > 0 && !turn.querySelector(':scope > .work-summary')) {
        turn.prepend(workSummary(`Worked for ${formatDuration(agent.durationMs)}`));
      }
    }
    syncStepLines(turn);
    syncPriorThoughtFolds(turn);
    syncDetailBundles(effectiveDetailLevel());
    log.scrollTop = agentWorking(agent) ? log.scrollHeight : 0;
    syncScroll();
    renderAgentTabs();
    if (switched) {
      agentPane.style.setProperty('--tab-dir', String(tabDir));
      agentPane.classList.remove('is-tab-entering');
      void agentPane.offsetWidth;
      agentPane.classList.add('is-tab-entering');
      agentPane.addEventListener('animationend', () => agentPane.classList.remove('is-tab-entering'), { once: true });
    }
  }
  agentTabs.addEventListener('scroll', () => {
    agentsModal.el.classList.toggle('is-scrolled', (agentLog?.el.scrollTop || 0) > 4 || agentTabs.scrollTop > 4);
  }, { passive: true });

  function toggleAgentSteps(turn, expand) {
    if (!turn) return;
    for (const summary of turn.querySelectorAll(':scope > .work-summary:not(.is-empty)')) {
      if (expand) {
        if (!summary.open) { summary.dataset.promptExpanded = '1'; summary.open = true; }
      } else if (summary.dataset.promptExpanded === '1') {
        if (effectiveDetailLevel() < 4) summary.open = false;
        delete summary.dataset.promptExpanded;
      }
    }
    for (const strip of turn.querySelectorAll(':scope > .step-strip')) {
      const want = Boolean(expand);
      strip.classList.toggle('is-open', want);
      strip.setAttribute('aria-expanded', String(want));
      const first = strip.nextElementSibling;
      if (first) { if (want) openStepRuns.add(first); else openStepRuns.delete(first); }
    }
  }

  function renderAgentEvent(event, follow) {
    if (!agentLog) return;
    const log = agentLog.el;
    const turn = agentLog.turn;
    const pinned = log.scrollHeight - log.scrollTop - log.clientHeight < 48;
    if (event.type === 'task') {
      const group = document.createElement('div');
      group.className = 'msg-group msg-group-user agents-task-group';
      const task = document.createElement('div');
      task.className = 'msg msg-user agents-task';
      const body = document.createElement('div');
      body.className = 'msg-body';
      body.appendChild(buildMessageBody(event.text || ''));
      const more = document.createElement('button');
      more.type = 'button';
      more.className = 'agents-task-more';
      more.textContent = 'Show full prompt';
      more.hidden = true;
      const syncTaskLabel = () => {
        const open = task.classList.contains('is-open');
        const hasSteps = Boolean(turn.querySelector(':scope > .work-summary:not(.is-empty), :scope > .step-strip, .tool-card'));
        more.textContent = open ? 'Show less' : (hasSteps ? 'Show full prompt & steps' : 'Show full prompt');
      };
      const setPromptExpanded = (open, { withSteps = false } = {}) => {
        task.classList.toggle('is-open', open);
        if (withSteps) toggleAgentSteps(turn, open);
        syncTaskLabel();
      };
      more.addEventListener('click', (ev) => {
        ev.stopPropagation();
        setPromptExpanded(!task.classList.contains('is-open'), { withSteps: true });
      });
      // Clicking the clamped prompt bubble itself expands/collapses the full prompt.
      task.addEventListener('click', (ev) => {
        if (!task.classList.contains('is-clamped')) return;
        if (ev.target.closest('a, button, code, pre')) return;
        if (window.getSelection?.()?.toString()) return;
        setPromptExpanded(!task.classList.contains('is-open'), { withSteps: false });
      });
      task.append(body, more);
      group.appendChild(task);
      log.insertBefore(group, turn);
      agentLog.task = { el: task, syncTaskLabel };
      requestAnimationFrame(() => {
        const clamped = body.scrollHeight > body.clientHeight + 2;
        more.hidden = !clamped;
        task.classList.toggle('is-clamped', clamped);
        syncTaskLabel();
      });
    } else if (event.type === 'result' && event.text) {
      // Fold preceding steps into the regular chat work-summary right before the final rendered answer.
      foldSteps(turn);
      const answer = document.createElement('div');
      answer.className = `msg msg-assistant agents-answer${event.error ? ' is-error' : ''}`;
      answer.innerHTML = '<div class="msg-body"></div>';
      answer.firstChild.appendChild(buildMessageBody(event.text));
      turn.appendChild(answer);
      if (follow) {
        syncStepLines(turn);
        syncDetailBundles(effectiveDetailLevel());
      }
    } else if (event.type === 'delta' && event.text) {
      // Text blocks in a row read as one reply; a step in between starts a new one.
      if (!agentLog.bubble || turn.lastElementChild !== agentLog.bubble) {
        foldSteps(turn);
        agentLog.bubble = document.createElement('div');
        agentLog.bubble.className = 'msg msg-assistant';
        agentLog.bubble.dataset.raw = '';
        agentLog.bubble.innerHTML = '<div class="msg-body"></div>';
        turn.appendChild(agentLog.bubble);
      }
      const bubble = agentLog.bubble;
      bubble.dataset.raw += (bubble.dataset.raw ? '\n\n' : '') + event.text.trim();
      const body = bubble.querySelector('.msg-body');
      body.textContent = '';
      body.appendChild(buildMessageBody(bubble.dataset.raw));
    } else if (event.type === 'notice' && event.text) {
      appendNotice(event.text, null, { target: turn });
    } else if (event.type === 'thought' && event.text) {
      const fold = document.createElement('details');
      fold.className = 'thought-fold';
      const summary = document.createElement('summary');
      summary.setAttribute('aria-label', 'Thought process');
      const icon = document.createElement('span');
      icon.className = 'thought-icon';
      icon.innerHTML = THOUGHT_ICON;
      const label = document.createElement('span');
      label.className = 'thought-label';
      label.textContent = 'Thought process';
      const preview = document.createElement('span');
      preview.className = 'thought-preview';
      preview.textContent = thoughtPreview(event.text);
      summary.append(icon, label, preview);
      const body = document.createElement('div');
      body.className = 'thought-body';
      body.appendChild(buildMessageBody(event.text.trim()));
      fold.append(summary, body);
      turn.appendChild(fold);
      if (follow) syncPriorThoughtFolds(turn);
    } else if (event.type === 'tool_start') {
      const command = event.command || event.file;
      const card = appendToolCard({ name: event.name, command, intent: event.summary, output: { text: '' }, done: event.done, diff: event.diff, startedAt: event.startedAt ?? event.at, durationMs: event.durationMs, host: turn });
      if (event.toolId) agentLog.cards.set(event.toolId, card);
      if (follow) {
        agentLog.task?.syncTaskLabel?.();
        syncStepLines(turn);
      }
    } else if (event.type === 'tool_progress') {
      updateToolProgress(agentLog.cards.get(event.toolId), event);
    } else if (event.type === 'tool_end') {
      finishToolCard(agentLog.cards.get(event.toolId), event);
      if (follow) syncStepLines(turn);
    }
    if (follow && pinned) log.scrollTop = log.scrollHeight;
  }

  agentsBtn.addEventListener('click', () => {
    const all = agentsByRecent();
    if (!subagents.has(shownAgentId)) shownAgentId = (all.find(agentWorking) || all[0])?.id || null;
    openModal(agentsModal);
    if (shownAgentId) showAgent(shownAgentId);
    refreshAgents();
  });

  // ---------- Transcript ----------

  function clearEmptyState() {
    emptyMascot?.dispose();
    emptyMascot = null;
    const empty = transcriptEl.querySelector('.empty-state');
    if (empty) empty.remove();
  }
  // Clanker's interactive rig lives only in the empty state; launching never delays the chat stream.
  function emptyState() {
    emptyMascot?.dispose();
    const el = document.createElement('div');
    el.className = 'empty-state';
    el.innerHTML = `<div class="empty-mark"></div>
      <h2 class="empty-title">What are we working on?</h2>
      <p class="empty-lead">Claude, Codex and Gemini share this chat. Pick a model below, or leave it on Auto.</p>
      <ul class="empty-tips"><li><button type="button" data-mascot-action="mention"><kbd>@</kbd>mention a file</button></li><li><button type="button" data-mascot-action="action"><kbd>/</kbd>run an action</button></li><li><button type="button" data-mascot-action="image"><kbd>+</kbd>attach an image</button></li></ul>`;
    emptyMascot = window.createClankerMascot({ root: el, input: promptInput, modelPicker: modelPickerBtn, attach: attachBtn, mic: micBtn, schedule: scheduleBtn, transcript: transcriptEl });
    return el;
  }
  transcriptEl.querySelector('.empty-state')?.replaceWith(emptyState());

  // P17-E: streaming output only follows the tail while the reader is already
  // there; scrolling up to read earlier output is never yanked back down.
  // Only an upward scroll that ends away from the bottom lets go of the tail;
  // a burst of output landing between our scroll and its scroll event never does.
  let stickToEnd = true;
  let lastScrollTop = 0;
  let transcriptScrollFrame = 0;
  // The glass dock covers part of the scrollport, so native drag selection sees an edge below the visible chat.
  let transcriptSelectionDrag = null;
  let selectionScrollFrame = 0;
  function stopTranscriptSelectionDrag() {
    transcriptSelectionDrag = null;
    cancelAnimationFrame(selectionScrollFrame);
    selectionScrollFrame = 0;
  }
  function scrollTranscriptSelection(now) {
    selectionScrollFrame = 0;
    const drag = transcriptSelectionDrag;
    const selection = window.getSelection();
    if (!drag || drag.chatId !== currentChatId || !selection?.rangeCount || !transcriptEl.contains(selection.anchorNode)) return;
    if (!drag.extending && selection.isCollapsed) return;
    const rect = transcriptEl.getBoundingClientRect();
    const top = Math.max(0, rect.top);
    const bottom = Math.min(innerHeight, rect.bottom, queueStrip.parentElement.getBoundingClientRect().top);
    if (bottom <= top || drag.x < rect.left || drag.x >= rect.right) return;
    const zone = Math.min(42, (bottom - top) / 3);
    const depth = drag.y < top + zone ? drag.y - top - zone
      : drag.y > bottom - zone ? drag.y - bottom + zone : 0;
    if (!depth) return;
    drag.extending = true;
    stickToEnd = false;
    const dt = drag.lastFrame ? Math.min(32, now - drag.lastFrame) : 16;
    drag.lastFrame = now;
    const strength = Math.min(1, Math.abs(depth) / zone);
    const previousTop = transcriptEl.scrollTop;
    transcriptEl.scrollTop += Math.sign(depth) * Math.max(1, (140 + strength * 760) * dt / 1000);
    const inset = Math.min(7, (bottom - top) / 3); // keep the caret above the queue's resize grip
    const y = Math.max(top + inset, Math.min(bottom - inset, drag.y));
    const caret = document.caretRangeFromPoint(drag.x, y);
    if (caret && transcriptEl.contains(caret.startContainer)) {
      selection.extend(caret.startContainer, caret.startOffset);
    }
    if (transcriptEl.scrollTop !== previousTop) selectionScrollFrame = requestAnimationFrame(scrollTranscriptSelection);
  }
  transcriptEl.addEventListener('pointerdown', event => {
    if (event.pointerType !== 'mouse' || event.button !== 0 ||
      event.target.closest('button, input, textarea, select, [role="button"], [contenteditable], [draggable="true"]')) return;
    stopTranscriptSelectionDrag();
    transcriptSelectionDrag = { chatId: currentChatId, pointerId: event.pointerId, x: event.clientX, y: event.clientY };
  });
  window.addEventListener('pointermove', event => {
    const drag = transcriptSelectionDrag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (!(event.buttons & 1)) { stopTranscriptSelectionDrag(); return; }
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (!selectionScrollFrame) selectionScrollFrame = requestAnimationFrame(scrollTranscriptSelection);
  }, { passive: true });
  for (const type of ['pointerup', 'pointercancel', 'blur', 'dragstart']) {
    window.addEventListener(type, stopTranscriptSelectionDrag, true);
  }
  function isTranscriptNearBottom(threshold = 80) {
    return transcriptEl.scrollHeight - transcriptEl.scrollTop - transcriptEl.clientHeight <= threshold;
  }
  let lastFadePx = -1;
  function updateTranscriptFade() {
    const top = transcriptEl.scrollTop;
    const px = top <= 1 ? 0 : Math.min(100, Math.max(0, Math.round((top / 60) * 100)));
    if (px === lastFadePx) return;
    lastFadePx = px;
    transcriptEl.style.setProperty('--fade', `${px}px`);
    transcriptEl.classList.toggle('has-fade', px > 0);
  }
  transcriptEl.addEventListener('scroll', () => {
    updateTranscriptFade();
    const top = transcriptEl.scrollTop;
    const scrollingUp = top < lastScrollTop;
    if (scrollingUp) stickToEnd = false;
    else if (isTranscriptNearBottom() && !transcriptSelectionDrag?.extending) stickToEnd = true;
    lastScrollTop = top;
    if (!chatFind?.isJumping) {
      if (scrollingUp) loadEarlierHistory(true);
      loadVisibleGaps(scrollingUp);
    }
  }, { passive: true });
  // Scrolls the tail into view the way a spring would: a critically damped approach with no jump at the start or the end.
  // A new message lands below the fold in one frame; snapping to it moves the whole conversation a hundred pixels at once.
  // The target is read every frame, so a dock that is still growing underneath is followed rather than overshot.
  const GLIDE_OMEGA = 19; // rad/s: settles in about a third of a second
  let tailGlide = 0;
  function glideTranscriptToEnd() {
    if (restoringHistory) return;
    stickToEnd = true;
    if (REDUCED_MOTION.matches) { scrollTranscriptToEnd(true); return; }
    if (tailGlide) return;
    let last = performance.now(), velocity = 0, remainder = 0;
    const chatId = currentChatId;
    const finish = () => { tailGlide = 0; transcriptEl.scrollTop = transcriptEl.scrollHeight; lastScrollTop = transcriptEl.scrollTop; updateTranscriptFade(); };
    const step = (now) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000)); last = now;
      const position = transcriptEl.scrollTop + remainder;
      const gap = transcriptEl.scrollHeight - transcriptEl.clientHeight - position;
      if (!stickToEnd || (transcriptEl.scrollTop < lastScrollTop - 1 && !isTranscriptNearBottom(2))) { stickToEnd = false; tailGlide = 0; return; }
      if (gap < 0.6 || chatId !== currentChatId) { finish(); return; }
      const decay = Math.exp(-GLIDE_OMEGA * dt), carry = velocity + GLIDE_OMEGA * gap;
      const nextGap = (gap + carry * dt) * decay;
      velocity = (velocity - GLIDE_OMEGA * carry * dt) * decay;
      const nextPosition = position + gap - nextGap;
      transcriptEl.scrollTop = nextPosition;
      lastScrollTop = transcriptEl.scrollTop;
      remainder = nextPosition - lastScrollTop; // preserve subpixel movement when the browser rounds scrollTop
      updateTranscriptFade();
      tailGlide = requestAnimationFrame(step);
    };
    tailGlide = requestAnimationFrame(step);
  }
  function scrollTranscriptToEnd(force = false) {
    if (restoringHistory) return;
    if (tailGlide && stickToEnd) return; // the glide is already carrying the tail; a snap here would undo it
    if (!force && !stickToEnd) return;
    stickToEnd = true;
    if (transcriptScrollFrame) return;
    const chatId = currentChatId;
    transcriptScrollFrame = requestAnimationFrame(() => {
      transcriptScrollFrame = 0;
      if (chatId !== currentChatId || !stickToEnd) return;
      transcriptEl.scrollTop = transcriptEl.scrollHeight;
      lastScrollTop = transcriptEl.scrollTop;
      updateTranscriptFade();
      loadEarlierHistory(); // short pages fill the viewport without loading the whole conversation
    });
  }
  // P17-N: content that grows after the scroll (code highlighting, KaTeX,
  // images decoding, a turn collapsing) re-pins the tail while stuck to it.
  let lastTranscriptH = -1;
  const pinToEnd = new ResizeObserver(() => {
    const h = transcriptEl.clientHeight;
    if (h !== lastTranscriptH) { lastTranscriptH = h; transcriptEl.style.setProperty('--transcript-h', `${h}px`); }
    if (stickToEnd && !tailGlide) {
      transcriptEl.scrollTop = transcriptEl.scrollHeight;
      lastScrollTop = transcriptEl.scrollTop;
      updateTranscriptFade();
    }
  });
  pinToEnd.observe(transcriptEl); // the composer growing shrinks the viewport too
  for (const el of transcriptEl.children) pinToEnd.observe(el);
  new MutationObserver(records => {
    for (const { addedNodes, removedNodes } of records) {
      for (const el of removedNodes) if (el.nodeType === Node.ELEMENT_NODE) pinToEnd.unobserve(el);
      for (const el of addedNodes) if (el.nodeType === Node.ELEMENT_NODE) pinToEnd.observe(el);
    }
  }).observe(transcriptEl, { childList: true });
  updateTranscriptFade();
  // A tool card opened at the tail keeps the tail in view; anywhere else,
  // CSS overflow-anchor holds the viewport steady. (`toggle` doesn't bubble.)
  transcriptEl.addEventListener('toggle', (event) => {
    if (event.target.matches?.('.tool-card') && event.target.open && stickToEnd) scrollTranscriptToEnd(true);
  }, true);

  // ---------- Message actions: time, copy, answer, revert ----------
  const REVERT_ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 7.75A5.5 5.5 0 1 0 4.1 3.9L2.5 5.5"/><path d="M2.5 2.5v3h3"/><path d="M8 5.25V8l2 1.25"/></svg>';
  async function requestRevertToMessage(index) {
    const hasDraft = Boolean(promptInput.value.trim() || attachments.length || replyQuotes.length || selectedSkills.length);
    if (hasDraft) {
      const ok = await showConfirmDialog({
        title: 'Revert to this message?',
        body: 'Reverting forks the chat here and replaces your current composer draft.',
        confirmText: 'Revert & replace draft',
        cancelText: 'Keep draft',
        danger: true,
      });
      if (!ok) return;
    }
    vscode.postMessage({ type: 'revertToMessage', index });
  }
  const REPLY_NAMES = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini' };
  transcriptEl.addEventListener('click', event => {
    if (event.pointerType !== 'touch') return;
    const group = event.target.closest('.msg-group-user');
    transcriptEl.querySelector('.is-touch-dock')?.classList.remove('is-touch-dock');
    group?.classList.add('is-touch-dock');
  });

  transcriptEl.addEventListener('contextmenu', (event) => {
    const img = event.target.closest('img:not(.attachment-pdf)');
    if (!img || img.closest('.attachment-chip')) return;
    event.preventDefault();
    event.stopPropagation();
    const card = img.closest('.chat-image-card');
    const localPath = card?._preview?.path || card?.dataset.path || '';
    const rawName = (card?._preview?.name || card?.dataset.label || baseName(localPath) || img.getAttribute('alt') || img.src.split('/').pop()?.split('?')[0] || 'image.png').trim();
    const name = /\.[a-z0-9]{2,5}$/i.test(rawName) ? rawName : (baseName(localPath) || 'image.png');
    const bubble = img.closest('.msg');
    openImageContextMenu(event.clientX, event.clientY, { uri: img.src, name, ...(localPath ? { path: localPath } : {}) }, img, null, null,
      () => answerPreview({ path: localPath, name, mediaKind: 'image', bubble }));
  });

  // Right-click copies what is under the pointer: the selection, a file, link, code block, table cell, paragraph or the whole
  // message (media/copy-targets.js decides). Typing fields and Shift+right-click keep the browser's own menu.
  async function copyToClipboard(text, noun) {
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
      else throw new Error('no clipboard API');
    } catch {
      const area = document.createElement('textarea');
      area.value = text; area.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
      document.body.appendChild(area); area.select();
      const ok = document.execCommand('copy');
      area.remove();
      if (!ok) { showToast('Could not copy to the clipboard.', { error: true }); return; }
    }
    showToast(`Copied ${noun || 'text'}.`);
  }
  function selectionUnderPointer(event) {
    const selection = window.getSelection?.();
    if (!selection || selection.isCollapsed || !selection.rangeCount || !selection.toString().trim()) return '';
    const rects = [...selection.getRangeAt(0).getClientRects()];
    const hit = rects.some((r) => event.clientX >= r.left - 2 && event.clientX <= r.right + 2 && event.clientY >= r.top - 2 && event.clientY <= r.bottom + 2);
    return hit ? selection.toString() : '';
  }
  document.addEventListener('contextmenu', (event) => {
    if (event.defaultPrevented || event.shiftKey || event.pointerType === 'touch' || !window.copyTargets) return;
    if (event.target.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"]')) return;
    const targets = window.copyTargets.targetsAt(event.target, { selection: selectionUnderPointer(event) });
    event.preventDefault(); // never the generic Cut/Copy/Paste, which copies nothing unless something is selected
    if (!targets.length) { closeImageMenu?.(); return; }
    const badge = event.target.closest?.('#transcript .file-badge');
    const badgeFallbackPaths = parseFallbackPaths(event.target.closest?.('.file-badge')?.dataset?.fallbackPaths);
    const fbOpt = badgeFallbackPaths.length ? { fallbackPaths: badgeFallbackPaths } : {};
    const entries = targets.map((target) => {
      switch (target.kind) {
        case 'answer': return { icon: REPLY_ICON, text: target.label, action: 'answer', run: () => addReplyQuote(target.text, target.source, { kind: target.quoteKind || '', bubble: event.target.closest('.msg') }) };
        case 'answerTool': return { icon: REPLY_ICON, text: target.label, action: 'answer', run: () => answerToolCard({ card: target.card, selection: target.selection, rowLine: target.rowLine, rowPath: target.rowPath }) };
        case 'answerPreview': return { icon: REPLY_ICON, text: target.label, action: 'answer', run: () => answerPreview({ path: target.path, name: target.name, mediaKind: target.mediaKind, ext: target.ext, bubble: event.target.closest('.msg') }) };
        case 'markupImage': return { icon: MARKUP_ICON, text: target.label, action: 'markup-image', run: () => openChatImageMarkup(target.path, target.labelText) };
        case 'openFile': return { icon: OPEN_ICON, text: target.label, action: 'open', run: () => vscode.postMessage({ type: 'openFile', path: target.path, line: target.line, ...fbOpt }) };
        case 'editFile': return { icon: MARKUP_ICON, text: target.label, action: 'edit', run: () => vscode.postMessage({ type: 'openFile', path: target.path, line: target.line, edit: true, ...fbOpt }) };
        case 'revealFile': return { icon: FOLDER_ICON, text: target.label, action: 'reveal', run: () => vscode.postMessage({ type: 'revealFile', path: target.path, ...fbOpt }) };
        case 'openUrl': return { icon: OPEN_ICON, text: target.label, action: 'open-link', run: () => vscode.postMessage({ type: 'openUrl', url: target.url }) };
        case 'download': return { icon: DOWNLOAD_ICON, text: target.label, action: 'download', run: () => downloadAttachment(target.attachment) };
        case 'copyPath': return { icon: COPY_ICON, text: target.label, action: 'copy-path', run: () => vscode.postMessage({ type: 'copyFilePath', path: target.path, mode: 'path', ...fbOpt }) };
        case 'copyFile': return { icon: COPY_ICON, text: target.label, action: 'copy-file', run: () => vscode.postMessage({ type: 'copyFilePath', path: target.path, mode: 'file', ...fbOpt }) };
        default: return { icon: COPY_ICON, text: target.label, action: 'copy', hint: target.hint, run: () => { void copyToClipboard(target.text, target.noun); } };
      }
    });
    if (badge && !badge.dataset.line && (badge.dataset.ext === 'pdf'
      || ['text', 'doc', 'docx'].includes(window.attachmentDocs?.kind({ name: badge.dataset.path })))) {
      entries.unshift({ icon: MARKUP_ICON, text: 'Review in preview', action: 'review-preview', run: () => openChatAttachmentGallery(badge) });
    }
    showContextMenu(event.clientX, event.clientY, 'Copy actions', entries);
  });

  function formatTime(at) {
    return at ? window.chatTime.messageTime(at, { locale: TIME_PREFS.locale, hourCycle: HOUR_CYCLE }) : '';
  }

  function iconAction(icon, label, onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'msg-action';
    btn.innerHTML = icon;
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.addEventListener('click', () => onClick(btn));
    return btn;
  }

  function copyText(btn, text) {
    if (!navigator.clipboard?.writeText) return;
    navigator.clipboard.writeText(text).then(() => {
      btn.classList.add('copied');
      btn.innerHTML = CHECK_ICON;
      setTimeout(() => { btn.classList.remove('copied'); btn.innerHTML = COPY_ICON; }, 1400);
    }, () => showToast('Could not copy to the clipboard.', { error: true }));
  }

  function messageActions(at, getText, extra = []) {
    const row = document.createElement('div');
    row.className = 'msg-actions';
    const time = document.createElement('time');
    time.className = 'msg-time';
    time.textContent = formatTime(at);
    if (at) time.dateTime = new Date(at).toISOString();
    row.append(time);
    row.append(iconAction(COPY_ICON, 'Copy', (btn) => copyText(btn, getText())), ...extra);
    return row;
  }

  // The droid's voice (aiChatPanel.droidSounds): pitch-bent triangle waves, 600-2400 Hz. A rising chirp for done,
  // a low falling warble for an error. Nothing is loaded; the notes are drawn here.
  let droidAudio = null;
  function playDroid(kind) {
    try {
      const vol = currentMediaVolume / 100;
      if (vol <= 0) return;
      droidAudio = droidAudio || new AudioContext();
      if (droidAudio.state === 'suspended') droidAudio.resume();
      // [from Hz, to Hz, start s, length s]
      const notes = kind === 'warn' ? [[520, 380, 0, 0.16], [440, 300, 0.14, 0.16], [380, 240, 0.28, 0.22]] : [[900, 1300, 0, 0.09], [1200, 1800, 0.1, 0.09], [1700, 2400, 0.2, 0.16]];
      const now = droidAudio.currentTime;
      for (const [from, to, start, length] of notes) {
        const osc = droidAudio.createOscillator();
        const gain = droidAudio.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(from, now + start);
        osc.frequency.exponentialRampToValueAtTime(to, now + start + length);
        gain.gain.setValueAtTime(0.0001, now + start);
        gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, 0.07 * vol), now + start + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + start + length);
        osc.connect(gain).connect(droidAudio.destination);
        osc.start(now + start);
        osc.stop(now + start + length + 0.02);
      }
    } catch { /* no audio device: silence is fine */ }
  }

  // Dictation cues (aiChatPanel.voiceSounds), played once the microphone is really recording and when it stops: a rising
  // pair of sine blips for "you are live", a single falling one for "got it".
  function warmMicCue() {
    try {
      droidAudio = droidAudio || new AudioContext();
      if (droidAudio.state === 'suspended') droidAudio.resume();
    } catch { /* no audio device: the cue stays silent */ }
  }
  function playMicCue(kind) {
    try {
      const vol = currentMediaVolume / 100;
      if (vol <= 0) return;
      droidAudio = droidAudio || new AudioContext();
      if (droidAudio.state === 'suspended') droidAudio.resume();
      // [Hz, start s, length s]
      const notes = kind === 'start' ? [[660, 0, 0.08], [990, 0.09, 0.11]] : [[760, 0, 0.12]];
      const now = droidAudio.currentTime;
      for (const [hz, start, length] of notes) {
        const osc = droidAudio.createOscillator();
        const gain = droidAudio.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(hz, now + start);
        gain.gain.setValueAtTime(0.0001, now + start);
        gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, 0.12 * vol), now + start + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + start + length);
        osc.connect(gain).connect(droidAudio.destination);
        osc.start(now + start);
        osc.stop(now + start + length + 0.02);
      }
    } catch { /* no audio device: silence is fine */ }
  }

  // Undo turn: the last reply gets one more action when its turn changed files (lib/turn-undo.js; /undo does the same).
  const UNDO_ICON = '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3 8a5 5 0 1 0 1.6-3.7" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/><path d="M3 2.75v2.5h2.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  function dropUndo() { transcriptEl.querySelectorAll('.undo-action').forEach((el) => el.remove()); }
  function offerUndo(count, diff) {
    dropUndo();
    const turn = count ? transcriptEl.lastElementChild : null; // the latest turn only, even when it ended in tools with no reply text
    if (!turn) return;
    let row = [...turn.querySelectorAll('.msg-assistant .msg-actions')].pop();
    if (!row) { row = document.createElement('div'); row.className = 'msg-actions'; turn.append(row); }
    const label = `${count} file${count === 1 ? '' : 's'}`;
    const undo = iconAction(UNDO_ICON, `Undo this turn: ${label} go back to how they were before it`, () => vscode.postMessage({ type: 'undoTurn' }));
    undo.classList.add('undo-action');
    undo.append(`Undo · ${label}`); // labelled: an icon alone hid the one action that matters after a bad turn
    row.append(undo);
    if (diff?.files?.length) turn.append(turnDiffList(diff));
  }

  // What the turn changed: "3 files, +42 / -11", opening to the files. A file opens the editor's diff (host: ChatRun.openTurnDiff),
  // and modified text files can expand inline per-hunk Keep / Revert controls.
  function turnDiffList(diff) {
    const box = document.createElement('details');
    box.className = 'undo-action turn-diff';
    const head = document.createElement('summary');
    const total = document.createElement('span');
    total.textContent = `${diff.count} file${diff.count === 1 ? '' : 's'} changed`;
    const sum = document.createElement('span');
    sum.className = 'turn-diff-sum';
    sum.append(Object.assign(document.createElement('span'), { className: 'turn-diff-add', textContent: `+${diff.add}` }), ' ', Object.assign(document.createElement('span'), { className: 'turn-diff-del', textContent: `\u2212${diff.del}` }));
    head.append(total, sum);
    box.append(head);
    const list = document.createElement('div');
    list.className = 'turn-diff-files';
    diff.files.forEach((file, index) => {
      const wrap = document.createElement('div');
      wrap.className = 'turn-diff-entry';
      const row = document.createElement('div');
      row.className = 'turn-diff-row';
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'turn-diff-file';
      item.title = `Open the diff for ${file.path}`;
      const status = Object.assign(document.createElement('span'), { className: `turn-diff-status status-${file.status}`, textContent: file.status === 'A' ? 'new' : file.status === 'D' ? 'deleted' : 'edited' });
      const name = Object.assign(document.createElement('span'), { className: 'turn-diff-name', textContent: file.path });
      const counts = Object.assign(document.createElement('span'), { className: 'turn-diff-counts', textContent: file.add === null ? 'binary' : `+${file.add} \u2212${file.del}` });
      item.append(status, name, counts);
      item.addEventListener('click', () => vscode.postMessage({ type: 'openTurnDiff', index }));
      row.append(item);
      let drawer = null;
      if (file.status === 'M' && file.add !== null) {
        const hunksBtn = document.createElement('button');
        hunksBtn.type = 'button';
        hunksBtn.className = 'turn-diff-hunks-btn';
        hunksBtn.textContent = 'Hunks';
        hunksBtn.title = 'Review and accept or revert individual hunks';
        hunksBtn.setAttribute('aria-expanded', 'false');
        drawer = document.createElement('div');
        drawer.className = 'turn-hunks-drawer';
        drawer.dataset.fileIndex = String(index);
        drawer.hidden = true;
        hunksBtn.addEventListener('click', () => {
          const open = drawer.hidden;
          drawer.hidden = !open;
          hunksBtn.setAttribute('aria-expanded', String(open));
          if (open && !drawer.dataset.loaded) {
            drawer.textContent = 'Loading hunks\u2026';
            vscode.postMessage({ type: 'requestTurnHunks', index });
          }
        });
        row.append(hunksBtn);
      }
      wrap.append(row);
      if (drawer) wrap.append(drawer);
      list.append(wrap);
    });
    if (diff.count > diff.files.length) list.append(Object.assign(document.createElement('div'), { className: 'turn-diff-more', textContent: `\u2026 and ${diff.count - diff.files.length} more` }));
    box.append(list);
    return box;
  }

  function renderTurnFileHunks({ fileIndex, hunks, error }) {
    const diffBoxes = [...transcriptEl.querySelectorAll('.turn-diff')];
    const box = diffBoxes.pop();
    const drawer = box?.querySelector(`.turn-hunks-drawer[data-file-index="${fileIndex}"]`);
    if (!drawer) return;
    drawer.dataset.loaded = '1';
    drawer.replaceChildren();
    if (error) {
      drawer.append(Object.assign(document.createElement('div'), { className: 'turn-hunk-empty', textContent: error }));
      return;
    }
    if (!Array.isArray(hunks) || !hunks.length) {
      drawer.append(Object.assign(document.createElement('div'), { className: 'turn-hunk-empty', textContent: 'No remaining hunks.' }));
      return;
    }
    for (const hunk of hunks) {
      const card = document.createElement('div');
      card.className = 'turn-hunk-card';
      const top = document.createElement('div');
      top.className = 'turn-hunk-head';
      const title = Object.assign(document.createElement('span'), { className: 'turn-hunk-range', textContent: hunk.header || `Hunk ${hunk.index + 1}` });
      const actions = document.createElement('span');
      actions.className = 'turn-hunk-actions';
      const keepBtn = Object.assign(document.createElement('button'), { type: 'button', className: 'turn-hunk-btn is-keep', textContent: 'Keep' });
      const revertBtn = Object.assign(document.createElement('button'), { type: 'button', className: 'turn-hunk-btn is-revert', textContent: 'Revert' });
      keepBtn.addEventListener('click', () => {
        card.classList.add('is-kept');
        keepBtn.textContent = 'Kept';
        keepBtn.disabled = true;
      });
      revertBtn.addEventListener('click', () => {
        revertBtn.disabled = true;
        revertBtn.textContent = 'Reverting\u2026';
        vscode.postMessage({ type: 'revertTurnHunk', fileIndex, hunkIndex: hunk.index });
      });
      actions.append(keepBtn, revertBtn);
      top.append(title, actions);
      const code = document.createElement('div');
      code.className = 'turn-hunk-code';
      for (const line of (hunk.lines || []).slice(0, 60)) {
        const el = document.createElement('div');
        el.className = `turn-hunk-line${line.startsWith('+') ? ' is-add' : line.startsWith('-') ? ' is-del' : ''}`;
        el.textContent = line;
        code.append(el);
      }
      card.append(top, code);
      drawer.append(card);
    }
    scrollTranscriptToEnd();
  }

  function offerPlanReview() {
    transcriptEl.querySelectorAll('.plan-review-bar').forEach((el) => el.remove());
    const turn = transcriptEl.lastElementChild;
    if (!turn) return;
    const bar = document.createElement('div');
    bar.className = 'plan-review-bar';
    const badge = Object.assign(document.createElement('span'), { className: 'plan-review-label', textContent: 'Plan ready — no files edited yet' });
    const actions = document.createElement('div');
    actions.className = 'plan-review-actions';
    const approveBtn = Object.assign(document.createElement('button'), { type: 'button', className: 'plan-review-btn is-primary', textContent: 'Approve & build' });
    const editBtn = Object.assign(document.createElement('button'), { type: 'button', className: 'plan-review-btn', textContent: 'Edit plan' });
    approveBtn.addEventListener('click', () => {
      bar.remove();
      setPlanMode(false);
      promptInput.value = 'Proceed with the approved plan above.';
      sendPrompt();
    });
    editBtn.addEventListener('click', () => {
      bar.remove();
      if (!promptInput.value.trim()) promptInput.value = 'Update the plan: ';
      autoGrow();
      renderComposerState();
      promptInput.focus();
      promptInput.setSelectionRange(promptInput.value.length, promptInput.value.length);
    });
    actions.append(editBtn, approveBtn);
    bar.append(badge, actions);
    turn.append(bar);
    scrollTranscriptToEnd();
  }

  // Your message: hovering shows time, Copy, and Revert. Revert forks the
  // chat just before this message and puts the message back in the composer.
  // The goo that fuses your bubble and its dock: blur, sharpen the alpha into one
  // liquid silhouette, then draw the untouched original back on top (text stays crisp).
  document.body.insertAdjacentHTML('beforeend', '<svg width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false"><filter id="msg-goo" x="-10%" y="-10%" width="120%" height="130%" color-interpolation-filters="sRGB"><feGaussianBlur in="SourceGraphic" stdDeviation="5" result="blur"/><feColorMatrix in="blur" mode="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 18 -7" result="goo"/><feComposite in="SourceGraphic" in2="goo" operator="atop"/></filter><filter id="tip-goo" filterUnits="userSpaceOnUse" x="-320" y="-40" width="420" height="140" color-interpolation-filters="sRGB"><feGaussianBlur in="SourceGraphic" stdDeviation="5" result="blur"/><feColorMatrix in="blur" mode="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 18 -7" result="goo"/><feComposite in="SourceGraphic" in2="goo" operator="atop"/></filter></svg>'); // tip-goo: same goo, a wide fixed region for a tag hanging off a 32px button

  // Prompts and quoted answers each have a height budget and share the Show more / Show less toggle.
  // Dynamic: the clamp follows the text. Resizing the panel, loading a font or revealing a hidden chat re-measures it, so the
  // toggle appears only while there is more to show, and goes away when the whole block fits.
  function clampTarget(container, host, body) {
    container.classList.add('is-clamped');
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'msg-clamp-toggle';
    toggle.textContent = 'Show more';
    toggle.setAttribute('aria-expanded', 'false');
    if (body.id) toggle.setAttribute('aria-controls', body.id);
    toggle.addEventListener('click', (event) => {
      event.stopPropagation();
      const expanded = container.classList.toggle('is-expanded');
      toggle.textContent = expanded ? 'Show less' : 'Show more';
      toggle.setAttribute('aria-expanded', String(expanded));
    });
    host.append(toggle);
  }

  function unclampTarget(container, host) {
    container.classList.remove('is-clamped', 'is-expanded');
    host.querySelector(':scope > .msg-clamp-toggle')?.remove();
  }

  const userClampTargets = new Map(); // body -> { container, host, lines }
  const dirtyUserClamps = new Set();
  let userClampFrame = 0;
  function settleUserClamps() {
    userClampFrame = 0;
    const bodies = [...dirtyUserClamps];
    dirtyUserClamps.clear();
    // Read every height first, then change classes: one layout for the whole batch.
    const verdicts = bodies.map((body) => {
      const entry = userClampTargets.get(body);
      const container = entry?.container;
      const hidden = !container?.isConnected || !body.clientWidth; // hidden (another tab, collapsed): nothing to measure, keep as is
      return { body, entry, hidden, overflows: !hidden && body.scrollHeight > (parseFloat(getComputedStyle(body).lineHeight) || 20) * (entry.lines || 3) + 4 };
    });
    for (const { body, entry, hidden, overflows } of verdicts) {
      if (!entry?.container?.isConnected) { userClampObserver.unobserve(body); userClampTargets.delete(body); continue; }
      if (hidden) continue;
      const clamped = entry.container.classList.contains('is-clamped');
      if (overflows && !clamped) clampTarget(entry.container, entry.host, body);
      else if (!overflows && clamped) unclampTarget(entry.container, entry.host);
    }
  }
  const userClampObserver = new ResizeObserver((records) => {
    for (const { target } of records) dirtyUserClamps.add(target);
    if (!userClampFrame) userClampFrame = requestAnimationFrame(settleUserClamps); // not in the observer: a class change resizes the box
  });
  function queueUserClamp(container, body, host = container?.querySelector('.msg-user-content'), lines = 3) {
    if (!container || !body || !host) return;
    userClampTargets.set(body, { container, host, lines });
    userClampObserver.observe(body); // also reports once straight away, which does the first measurement
  }

  // Claude woke up on its own (a background agent reported back). Nobody typed it, so it is a quiet divider, not a bubble.
  const isBackgroundPrompt = (message) => Boolean(message?.background || (message?.remote && message.text === 'Background work continued'));

  function settleTransientMarkers(turn = null) {
    if (turn) {
      const prev = turn.previousElementSibling;
      if (prev?.classList.contains('model-handoff-divider')) prev.classList.add('is-settled');
      return;
    }
    transcriptEl.querySelectorAll('.model-handoff-divider:not(.is-settled), .chat-notice.is-schedule:not(.is-settled)')
      .forEach((node) => node.classList.add('is-settled'));
  }

  function insertContextHandoff(turn, handoff) {
    if (!handoff?.from?.label || !handoff?.to?.label || turn.previousElementSibling?.classList.contains('model-handoff-divider')) return;
    const divider = document.createElement('div');
    divider.className = turn.querySelector('.msg-assistant') ? 'model-handoff-divider is-settled' : 'model-handoff-divider';
    if (handoff.from.agent) divider.dataset.fromAgent = handoff.from.agent;
    if (handoff.to.agent) divider.dataset.toAgent = handoff.to.agent;
    divider.setAttribute('role', 'note');
    divider.setAttribute('aria-label', `Context handoff from ${handoff.from.label} to ${handoff.to.label}`);
    const capsule = document.createElement('div');
    capsule.className = 'model-handoff-status';
    const route = document.createElement('span');
    route.className = 'model-handoff-route';
    const model = ({ agent, label }, side) => {
      const node = document.createElement('span');
      node.className = `model-handoff-model is-${side}`;
      node.dataset.agent = agent;
      node.title = label;
      const svg = (window.AGENT_ICONS && window.AGENT_ICONS[agent]) || '';
      if (svg) {
        const icon = document.createElement('span');
        icon.className = 'model-handoff-icon';
        icon.setAttribute('aria-hidden', 'true');
        icon.innerHTML = svg;
        node.append(icon);
      } else {
        node.classList.add('is-fallback');
      }
      const name = document.createElement('span');
      name.className = 'model-handoff-label';
      name.textContent = label;
      node.append(name);
      return node;
    };
    const arrow = document.createElement('span');
    arrow.className = 'model-handoff-arrow';
    arrow.setAttribute('aria-hidden', 'true');
    arrow.innerHTML = '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 6h7.5M6.75 3l3 3-3 3"/></svg>';
    route.append(model(handoff.from, 'from'), arrow, model(handoff.to, 'to'));
    capsule.append(route);
    divider.append(capsule);
    turn.before(divider);
  }

  let pendingQuoteSearch = null;
  let quoteJumpId = 0;
  function wireReplyJump(card, quote) {
    if (!quote.address && /^(?:Dropped selection$|Terminal(?: ·|$)|Git diff ·)|(?:^L|:)\d+(?:–\d+)?$/.test(quote.source)) return;
    card.classList.add('has-quote-jump');
    const label = card.querySelector('.quote-card-eyebrow');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = label.className;
    button.setAttribute('aria-label', `Jump to quoted message from ${quote.source}`);
    button.append(...label.childNodes);
    label.replaceWith(button);
    card.title = 'Jump to quoted message';
    card.addEventListener('click', async event => {
      if (event.target.closest('a, button, [role="button"]') && !button.contains(event.target)) return;
      if (window.getSelection()?.toString() && event.detail) return;
      const ticket = ++quoteJumpId;
      const owner = Number(card.closest('.msg-group-user').dataset.userIndex);
      const findTurn = index => transcriptEl.querySelector(`.msg-group-user[data-user-index="${index}"]`)?.closest('.turn');
      const bubbles = turn => [...turn.querySelectorAll('.msg-user, .msg-assistant')];
      const normalize = value => (value || '').replace(/\s+/g, ' ').trim();
      const excerpt = normalize(quote.text);
      const legacyMatch = turn => bubbles(turn).reverse().find(el => {
        if (el.matches('.msg-user') !== (quote.source === 'You')) return false;
        const source = turn.querySelector('.msg-agent-label, .turn-agent, .msg-role')?.textContent.trim().split(/\s*[·•]\s*/)[0];
        if (el.matches('.msg-assistant') && source && source !== quote.source && quote.source !== 'AI') return false;
        return [el.dataset.raw, el.querySelector('.msg-body, .msg-user-text')?.innerText].some(value => normalize(value).includes(excerpt));
      });
      let target;
      if (quote.address) {
        const [index, part] = quote.address.split('-').map(Number);
        if (index < owner) {
          if (!findTurn(index)) await loadHistoryFrom(index);
          const turn = findTurn(index);
          if (turn) target = bubbles(turn)[part];
        }
      } else {
        const older = [...transcriptEl.querySelectorAll('.msg-group-user')].reverse()
          .filter(group => Number(group.dataset.userIndex) < owner);
        for (const group of older) {
          target = legacyMatch(group.closest('.turn'));
          if (target) break;
        }
        if (!target && (historyStart || transcriptEl.querySelector('.history-gap'))) {
          const requestId = `reply-${ticket}`;
          const turns = await new Promise(resolve => {
            pendingQuoteSearch?.finish([]);
            const finish = rows => { clearTimeout(timer); pendingQuoteSearch = null; resolve(rows); };
            const timer = setTimeout(() => finish([]), 8000);
            pendingQuoteSearch = { requestId, finish };
            vscode.postMessage({ type: 'findInChat', chatId: currentChatId, requestId, query: excerpt.slice(0, 500), repliesOnly: quote.source !== 'You' });
          });
          for (const [index] of turns.slice().reverse()) {
            if (!card.isConnected || ticket !== quoteJumpId) return;
            if (index >= owner) continue;
            if (!findTurn(index)) await loadHistoryFrom(index);
            const turn = findTurn(index);
            if (turn && (target = legacyMatch(turn))) break;
          }
        }
      }
      if (!card.isConnected || ticket !== quoteJumpId) return;
      if (!target) return showToast('Original message could not be found.');
      stickToEnd = false;
      for (let parent = target.parentElement; parent && parent !== transcriptEl; parent = parent.parentElement) {
        if (parent.tagName === 'DETAILS') parent.open = true;
      }
      target.tabIndex = -1;
      target.focus({ preventScroll: true });
      const place = () => target.scrollIntoView({
        block: target.offsetHeight > transcriptEl.clientHeight ? 'start' : 'center', behavior: 'instant',
      });
      place();
      requestAnimationFrame(() => { if (target === document.activeElement) place(); });
      target.classList.add('quote-jump-target');
      setTimeout(() => target.classList.remove('quote-jump-target'), 1800);
    });
  }

  // An agent's emoji reaction to a prompt, pinned to the bubble's top-left corner like a tapback.
  const REACTION_AGENT_NAMES = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', copilot: 'Copilot', grok: 'Grok' };
  function setPromptReaction(group, reaction, { animate = false } = {}) {
    const bubble = group?.querySelector(':scope > .msg-user');
    if (!bubble) return;
    let badge = bubble.querySelector(':scope > .msg-reaction');
    const emoji = String(reaction?.emoji || '');
    if (!emoji) { badge?.remove(); return; }
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'msg-reaction';
      badge.setAttribute('role', 'img');
      bubble.append(badge);
    }
    const who = REACTION_AGENT_NAMES[reaction.agent] || 'The agent';
    badge.textContent = emoji;
    badge.title = `${who} reacted ${emoji}`;
    badge.setAttribute('aria-label', `${who} reacted ${emoji}`);
    group.classList.add('has-reaction');
    if (animate) {
      badge.classList.remove('is-new');
      void badge.offsetWidth; // restart the pop when a second reaction replaces the first
      badge.classList.add('is-new');
    }
  }
  function applyAutoSkillChip(group, autoSkill) {
    const name = typeof autoSkill === 'string' ? autoSkill.trim() : String(autoSkill?.name || '').trim();
    if (!group || !name) return;
    const bubble = group.querySelector('.msg-user');
    if (!bubble) return;
    if (bubble.querySelector('.skill-chip[data-skill]')?.dataset.skill === name || bubble.querySelector('.skill-chip.is-auto')) return;
    let strip = bubble.querySelector('.attachment-strip.msg-attachments');
    if (!strip) {
      strip = document.createElement('div');
      strip.className = 'attachment-strip msg-attachments';
      bubble.prepend(strip);
    }
    const meta = typeof autoSkill === 'object' && autoSkill ? autoSkill : { name };
    strip.append(skillChip(name, false, { auto: meta }));
  }
  function appendUserMessage(text, at = new Date().toISOString(), files = [], { scheduled = false, clientTurnId = null, background = false, contextHandoff, reaction = null, autoSkill = null } = {}) {
    const existing = clientTurnId && [...transcriptEl.querySelectorAll('.msg-group-user')].find(group => group.dataset.clientTurnId === clientTurnId);
    if (existing) {
      if (reaction) setPromptReaction(existing, reaction);
      if (autoSkill) applyAutoSkillChip(existing, autoSkill);
      insertContextHandoff(existing.parentElement, contextHandoff);
      if (contextHandoff || autoSkill) scrollTranscriptToEnd();
      return;
    }
    clearEmptyState();
    const group = document.createElement('div');
    group.className = 'msg-group msg-group-user';
    if (clientTurnId) group.dataset.clientTurnId = clientTurnId;
    if (background) {
      group.classList.add('msg-group-background');
      const label = document.createElement('div');
      label.className = 'msg-background-divider';
      label.textContent = text || 'Background work continued';
      group.append(label);
      const index = nextUserIndex++; // keeps stored user positions aligned
      group.dataset.userIndex = index;
      const turn = document.createElement('div');
      turn.className = 'turn';
      turn.appendChild(group);
      transcriptEl.appendChild(turn);
      currentTurnEl = turn;
      turnAnchor = group;
      turnStartedAt = Date.now();
      currentAssistantBubble = null;
      scrollTranscriptToEnd(true);
      return;
    }
    const bubble = document.createElement('div');
    bubble.className = 'msg msg-user';
    bubble.dataset.raw = text; // right-click "Copy message" copies exactly what was sent
    const { skills, quotes, body: messageBody } = extractLeadingQuotes(text, { attachmentsOnly: true });
    const body = document.createElement('div');
    body.className = 'msg-user-text';
    body.appendChild(buildMessageBody(messageBody));
    const quoteCards = quotes.map(quote => {
      const wrapper = document.createElement('div');
      const lines = quote.text.split('\n');
      if (quote.source) lines.unshift(`[${quote.source}]`);
      wrapper.innerHTML = renderBlockquote(lines, null, { separateReplyBody: true });
      const card = wrapper.firstElementChild;
      card.querySelector('.quote-card-body')?.append(buildMessageBody(quote.text));
      return { card, quote };
    });
    const autoSkillName = typeof autoSkill === 'string' ? autoSkill.trim() : String(autoSkill?.name || '').trim();
    const showAutoSkill = Boolean(autoSkillName && !skills.some((s) => s.toLowerCase() === autoSkillName.toLowerCase()));
    if (files?.length || skills.length || showAutoSkill || quoteCards.length) {
      const strip = document.createElement('div');
      strip.className = `attachment-strip msg-attachments${quoteCards.length ? ' msg-quotes' : ''}`;
      strip.append(
        ...files.map((file) => attachmentChip(file)),
        ...skills.map(name => skillChip(name, false)),
        ...(showAutoSkill ? [skillChip(autoSkillName, false, { auto: typeof autoSkill === 'object' ? autoSkill : { name: autoSkillName } })] : []),
        ...quoteCards.map(({ card }) => card),
      );
      bubble.appendChild(strip);
      for (const { card, quote } of quoteCards) {
        if (card.matches('.is-media')) {
          const mediaKind = card.dataset.mediaKind || 'file';
          const filePath = card.dataset.path || '';
          const thumb = card.querySelector('.quote-media-thumb');
          const metaEl = card.querySelector('.quote-card-meta-text');
          if (mediaKind === 'image' && filePath) hydrateQuoteThumbnail(thumb, filePath, metaEl, 'Image');
          if (filePath) {
            card.classList.add('is-previewable');
            card.addEventListener('click', (event) => {
              if (event.target.closest('button.quote-card-eyebrow')) return;
              if (window.getSelection?.()?.toString()) return;
              event.preventDefault();
              event.stopImmediatePropagation();
              peek({ type: mediaKind === 'image' ? 'image' : mediaKind === 'video' ? 'video' : 'file', value: filePath }, card);
            });
          }
        }
        if (card.matches('.is-reply') && quote.source) wireReplyJump(card, quote);
      }
    }
    const content = document.createElement('div');
    content.className = 'msg-user-content';
    content.append(body);
    bubble.append(content);
    const index = nextUserIndex++; // absolute position, including history not fetched yet
    body.id = `message-text-${index}`;
    group.dataset.userIndex = index;
    const revert = iconAction(REVERT_ICON, 'Revert to here (forks the chat, message goes back to the composer)', () => { void requestRevertToMessage(index); });
    const actions = messageActions(at, () => text, [revert]);
    group.append(bubble, actions);
    if (reaction) setPromptReaction(group, reaction);
    const turn = document.createElement('div');
    turn.className = 'turn';
    turn.appendChild(group);
    transcriptEl.appendChild(turn); // always top level, never inside the previous turn
    insertContextHandoff(turn, contextHandoff);
    queueUserClamp(bubble, body);
    quoteCards.forEach(({ card, quote }, quoteIndex) => {
      if (!card.matches('.quote-card.is-reply:not(.is-media)')) return;
      const quoteBody = card.querySelector('.quote-card-body');
      const quoteMain = card.querySelector('.quote-card-main');
      if (!quoteBody || !quoteMain) return;
      quoteBody.id = `message-quote-${index}-${quoteIndex}`;
      const excerpt = document.createElement('div');
      excerpt.className = 'quote-card-excerpt reply-quote-text';
      excerpt.textContent = queuePromptExcerpt(quote.text);
      quoteBody.before(excerpt);
      queueUserClamp(card, quoteBody, quoteMain, 2);
    });
    currentTurnEl = turn;
    turnAnchor = group;
    turnStartedAt = Date.now();
    currentAssistantBubble = null;
    if (restoringHistory) scrollTranscriptToEnd(true); else glideTranscriptToEnd();
  }

  // The auto-assigned role, as one quiet line in the reply header instead of the
  // paragraph the agent used to write about it. The tooltip says how to override it.
  const ROLE_ICON = '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.2"/><path d="M8 7.2v3.6M8 5.2v.1" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
  function roleChip(roleName) {
    const chip = document.createElement('span');
    chip.className = 'msg-role-chip';
    chip.title = 'Assigned automatically on this agent’s first turn in this chat. To work outside it, just say so in your message.';
    chip.append('Role: ' + roleName);
    chip.insertAdjacentHTML('beforeend', ROLE_ICON);
    return chip;
  }

  function buildRoleLabel(model, label = null, roleName = null) {
    const roleLabel = document.createElement('div');
    roleLabel.className = 'msg-role';
    roleLabel.dataset.agent = model;
    if (label) roleLabel.dataset.modelLabel = label;
    roleLabel.innerHTML = AGENT_ICONS[model] || '';
    roleLabel.append(label || REPLY_NAMES[model] || model); // the exact model, e.g. "GPT 6 Sol High"
    if (roleName) roleLabel.append(roleChip(roleName));
    return roleLabel;
  }

  function ensureTurnRole(model, label = null, roleName = null) {
    if (!model || !currentTurnEl?.isConnected) return null;
    currentTurnEl.dataset.agent ||= model;
    const existing = currentTurnEl.querySelector(':scope > .msg-role');
    const next = buildRoleLabel(model, label, roleName);
    if (existing) {
      if ((label && existing.dataset.modelLabel !== label) || (roleName && !existing.querySelector('.msg-role-chip'))) {
        existing.replaceWith(next);
        return next;
      }
      return existing;
    }
    if (turnAnchor?.parentElement === currentTurnEl) turnAnchor.after(next);
    else currentTurnEl.prepend(next);
    return next;
  }

  function appendAssistantDelta(textChunk, model, label = null, roleName = null) {
    if (!textChunk) return;
    if (textChunk.trim()) settleTransientMarkers(restoringHistory ? currentTurnEl : null);
    clearEmptyState();
    // Text that arrives after a tool/approval/question card continues in a
    // new bubble BELOW that card, never back up in the one above it.
    const last = turnHost().lastElementChild;
    const continued = currentAssistantBubble && (last === pendingEl ? last.previousElementSibling : last) !== currentAssistantBubble;
    if (continued) {
      currentAssistantBubble = null;
      textChunk = textChunk.replace(/^\s+/, '');
      if (!textChunk) return;
    }
    if (!currentAssistantBubble) {
      foldSteps();
      currentAssistantBubble = document.createElement('div');
      currentAssistantBubble.className = `msg msg-assistant${continued ? ' msg-continued' : ''}`;
      currentAssistantBubble.dataset.raw = '';
      if (model && !continued) {
        if (currentTurnEl?.isConnected) ensureTurnRole(model, label, roleName);
        else currentAssistantBubble.appendChild(buildRoleLabel(model, label, roleName));
      }
      const body = document.createElement('div');
      body.className = 'msg-body';
      currentAssistantBubble.appendChild(body);
      turnHost().appendChild(currentAssistantBubble);
      turnBubbles.push(currentAssistantBubble);
      floatLiveImageGenGrid(turnHost());
    }
    currentAssistantBubble.dataset.raw += textChunk;
    if (restoringHistory) renderAssistantBody(currentAssistantBubble);
    else {
      pendingAssistantBodies.add(currentAssistantBubble);
      if (!assistantRenderFrame) assistantRenderFrame = requestAnimationFrame(() => {
        assistantRenderFrame = 0;
        for (const bubble of pendingAssistantBodies) if (bubble.isConnected) renderAssistantBody(bubble);
        pendingAssistantBodies.clear();
        scrollTranscriptToEnd();
      });
    }
    scrollTranscriptToEnd();
  }

  const pendingAssistantBodies = new Set();
  let assistantRenderFrame = 0;
  // A streaming reply used to be re-parsed and replaced whole on every frame, so a long answer cost quadratic work and
  // lost any text selection. Finished blocks now stay in the DOM and only the tail after the last safe cut is rebuilt.
  // stableCut() picks cuts the renderer would have made anyway (so the result matches a full render, see
  // test/stream-incremental.mjs): the end of a closed code fence, and a blank line that no list, table, maths block or
  // footnote can reach across.
  const FENCE_RE = /```([^\n`]*)\n?([\s\S]*?)(```|$)/g;
  const NO_INCREMENTAL = /\[\^|<details/i;
  const BLANK_LINES = /\n(?:[ \t]*\n)+/g;
  const LIST_ANYWHERE_RE = new RegExp(LIST_RE.source, 'm'); // the renderer's own list-line test, over a whole chunk
  function paragraphCut(text, from, to) {
    let cut = from;
    BLANK_LINES.lastIndex = from;
    let sep;
    while ((sep = BLANK_LINES.exec(text)) && sep.index + sep[0].length <= to) {
      const end = sep.index + sep[0].length;
      const chunk = text.slice(cut, end);
      if (STANDALONE_IMAGE_RE.test(chunk.trim().split('\n').at(-1)) &&
          (end === to || text.slice(end).trimStart().startsWith('!'))) continue;
      if (/\$\$|\\\[/.test(chunk)) continue; // a maths block may span a blank line
      // A list goes on past a blank line while the next line is indented or another item; a line that starts with a letter ends it.
      if (LIST_ANYWHERE_RE.test(chunk) && !(end < to && /\p{L}/u.test(text[end]))) continue;
      cut = end;
    }
    return cut;
  }
  function stableCut(text, from) {
    let cut = from, start = from, m;
    FENCE_RE.lastIndex = from;
    while ((m = FENCE_RE.exec(text))) {
      if (m.index > start) cut = Math.max(cut, paragraphCut(text, start, m.index));
      if (m[3] !== '```') return Math.max(cut, m.index); // an unclosed fence is still growing
      start = cut = FENCE_RE.lastIndex;
    }
    return Math.max(cut, paragraphCut(text, start, text.length));
  }
  // ---------- Inline chat images (shared lightbox + VS Code pop-out + smart 4-image cap) ----------
  // Observe the turn so Chromium can still skip the layout of its offscreen contents.
  const PREVIEW_LOOKAHEAD = '1800px 0px';
  const chatImagePendingBubbles = new WeakMap();
  const chatImageObserver = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      chatImageObserver.unobserve(target);
      const cards = chatImagePendingBubbles.get(target);
      if (!cards) continue;
      chatImagePendingBubbles.delete(target);
      for (const card of cards) hydrateSingleChatImage(card);
    }
  }, { root: transcriptEl, rootMargin: PREVIEW_LOOKAHEAD });

  const tileHeights = new ResizeObserver(entries => {
    for (const { target, borderBoxSize } of entries) {
      const height = borderBoxSize[0]?.blockSize;
      if (height) target.style.gridRowEnd = `span ${Math.ceil((height + 8) / 4)}`;
    }
  });

  function sizeAttachmentTiles(grid) {
    const width = grid.clientWidth;
    if (!width) return;
    const cards = [...grid.querySelectorAll('.chat-image-card:not([hidden]), .chat-media-card:not([hidden])')];
    let row = [], total = 0;
    function fitRow() {
      let used = 0, edge = 0;
      for (const { card, preferred } of row) {
        edge += preferred * Math.min(1, width / total);
        const end = Math.min(48, Math.round(edge / width * 48));
        card.style.gridColumnEnd = `span ${Math.max(1, end - used)}`;
        used = end;
      }
      row = [];
      total = 0;
    }
    for (const card of cards.sort((a, b) => getComputedStyle(a).order - getComputedStyle(b).order)) {
      const media = card.querySelector('.chat-image-stage img, video');
      const kind = card.dataset.mediaKind;
      const ratio = card.dataset.previewRatio || (kind === 'video' ? 16 / 9
        : card.hasAttribute('data-preview-slot') ? 1.5 : media?.naturalWidth / media?.naturalHeight);
      const visual = !kind || kind === 'video';
      const minimum = !kind ? 128 : kind === 'cad' ? 360 : 320;
      const preferred = Math.min(width, Math.max(minimum, visual
        ? Math.min(520, (ratio || 1.5) * (cards.length === 1 ? 290 : 230))
        : kind === 'cad' ? 480 : 400) + 8);
      const item = { card, preferred, minimum };
      const scale = width / (total + preferred);
      if (row.length && [...row, item].some(i => i.preferred * scale < i.minimum)) fitRow();
      row.push(item);
      total += preferred;
      tileHeights.observe(card);
    }
    fitRow();
    for (const card of cards) {
      const h = card.offsetHeight;
      if (h) card.style.gridRowEnd = `span ${Math.ceil((h + 8) / 4)}`;
    }
  }

  const tileWidths = new ResizeObserver(entries => {
    for (const { target, contentRect } of entries) {
      if (target._tileWidth === contentRect.width) continue;
      target._tileWidth = contentRect.width;
      sizeAttachmentTiles(target);
    }
  });

  function watchAttachmentTiles(grid) {
    if (grid.parentElement?.matches('.attachment-tiles')) grid = grid.parentElement;
    if (!grid._resizeTiles) {
      let pending = false;
      grid._resizeTiles = () => {
        if (pending) return;
        pending = true;
        requestAnimationFrame(() => {
          pending = false;
          if (grid.isConnected) sizeAttachmentTiles(grid);
        });
      };
      grid.classList.add('attachment-tiles');
      tileWidths.observe(grid);
      grid.addEventListener('load', grid._resizeTiles, true);
      grid.addEventListener('loadedmetadata', grid._resizeTiles, true);
    }
    grid._resizeTiles();
  }

  function attachmentShelf(bubble) {
    let group = bubble.querySelector(':scope > .attachment-tiles');
    if (!group) {
      group = document.createElement('div');
      group.className = 'attachment-tile-shelf';
      bubble.insertBefore(group, bubble.querySelector(':scope > .msg-actions'));
      watchAttachmentTiles(group);
    }
    return group;
  }

  function updateChatImageGridCount(grid) {
    if (!grid) return;
    const visible = [...grid.querySelectorAll(':scope > .chat-image-card:not([hidden])')].length;
    if (visible > 0) grid.dataset.count = String(visible);
    const gallery = grid.closest('.chat-image-gallery');
    watchAttachmentTiles(gallery?.parentElement || grid);
    if (gallery) {
      const moreBtn = gallery.querySelector('.chat-image-more');
      const hasMore = Boolean(moreBtn && !moreBtn.hidden);
      gallery.hidden = visible === 0 && !hasMore;
    }
  }

  function claimPreviewDedup(scope, card, reply) {
    if (!scope || !reply) return false;
    const keys = [];
    if (reply.hash) keys.push(`h:${reply.hash}`);
    if (reply.path) keys.push(`p:${normImageKey(reply.path).toLowerCase()}`);
    if (!keys.length) return false;
    const owners = scope._previewOwners || (scope._previewOwners = new Map());
    for (const key of keys) {
      const owner = owners.get(key);
      if (owner && owner !== card && owner.isConnected) return true;
    }
    for (const key of keys) owners.set(key, card);
    return false;
  }

  function decodePreviewImage(img) {
    if (img.complete && img.naturalWidth > 0) return Promise.resolve();
    if (typeof img.decode === 'function') {
      return Promise.race([
        img.decode().catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 2500)),
      ]);
    }
    return new Promise((resolve) => {
      const done = () => { clearTimeout(t); resolve(); };
      const t = setTimeout(done, 2500);
      img.addEventListener('load', done, { once: true });
      img.addEventListener('error', done, { once: true });
    });
  }

  function setChatImageSize(card, width, height, beforePaint = false) {
    const ratio = width / height;
    if (!card.isConnected || !Number.isFinite(ratio) || ratio <= 0 || card.dataset.previewRatio) return;
    if (!beforePaint) {
      const viewport = transcriptEl.getBoundingClientRect();
      const bounds = card.getBoundingClientRect();
      // Once a reader can see the reserved slot, keep its geometry through decode.
      if (bounds.bottom > viewport.top && bounds.top < viewport.bottom) return;
    }
    card.dataset.previewRatio = ratio;
    card.style.setProperty('--preview-ratio', ratio);
    const grid = card.closest('.attachment-tiles');
    grid?._resizeTiles?.();
  }

  function hydrateSingleChatImage(card) {
    if (!card || !card.isConnected || card.dataset.hydrated) return;
    card.dataset.hydrated = '1';
    const file = card.dataset.path;
    const explicit = card.dataset.explicit === '1';
    const grid = card.closest('.chat-image-grid');
    const gallery = card.closest('.chat-image-gallery');
    const bubble = card.closest('.msg-assistant') || gallery || grid;
    const promoteOverflow = () => {
      if (gallery?._overflow?.length && grid) {
        const next = gallery._overflow.shift();
        const tmp = document.createElement('div');
        tmp.innerHTML = chatImageCardHtml({ file: next.file, ext: next.ext, label: next.label, explicit: false });
        const nextCard = tmp.firstElementChild;
        grid.append(nextCard);
        observeChatImage(nextCard);
        syncChatImageMoreButton(gallery);
      }
    };
    void loadPreview(file, {
      fallbackPaths: parseFallbackPaths(card.dataset.fallbackPaths),
      onImageSize: ({ width, height }) => setChatImageSize(card, width, height),
    }).then(async (reply) => {
      if (!card.isConnected) return;
      if (!reply || reply.error || !reply.uri) {
        card.classList.remove('is-loading');
        card.removeAttribute('aria-busy');
        if (explicit) {
          const fallback = fileBadge(file, card.dataset.label);
          if (fallback) {
            const tmp = document.createElement('span');
            tmp.innerHTML = fallback;
            card.replaceWith(tmp.firstElementChild);
          } else card.remove();
          if (grid && !grid.querySelector('.chat-image-card')) grid.replaceWith(...grid.childNodes);
          else updateChatImageGridCount(grid);
        } else {
          card.remove();
          promoteOverflow();
          updateChatImageGridCount(grid);
        }
        return;
      }
      if (claimPreviewDedup(bubble, card, reply)) {
        if (gallery) (gallery._dedupedPaths ||= new Set()).add(normImageKey(file));
        card.remove();
        if (explicit) {
          if (grid && !grid.querySelector('.chat-image-card')) grid.replaceWith(...grid.childNodes);
          else updateChatImageGridCount(grid);
        } else {
          promoteOverflow();
          updateChatImageGridCount(grid);
        }
        return;
      }
      card._preview = reply;
      const stage = card.querySelector('.chat-image-stage');
      if (stage) {
        const img = document.createElement('img');
        img.className = card.dataset.revealFromGen === '1' ? 'chat-image-reveal' : 'chat-image-fade';
        img.src = reply.uri;
        img.alt = card.dataset.label || reply.name || baseName(file);
        img.draggable = false;
        await decodePreviewImage(img);
        if (!card.isConnected) return;
        setChatImageSize(card, img.naturalWidth, img.naturalHeight);
        if (img.naturalWidth && !reply.width) {
          reply.width = img.naturalWidth;
          reply.height = img.naturalHeight;
        }
        stage.replaceChildren(img);
      }
      card.classList.remove('is-loading');
      card.removeAttribute('aria-busy');
      if (!explicit) card.hidden = false;
      card.classList.add('is-ready');
      updateChatImageGridCount(grid);
    });
  }

  function observeChatImage(card, immediate = false) {
    if (!card || card.dataset.observed) return;
    card.dataset.observed = '1';
    card.setAttribute('data-preview-slot', '');
    const cached = previewCache.get(card.dataset.path);
    if (cached) setChatImageSize(card, cached.width, cached.height, true);
    if (immediate) { hydrateSingleChatImage(card); return; }
    const anchor = card.closest('.turn') || card;
    let queue = chatImagePendingBubbles.get(anchor);
    if (!queue) {
      queue = new Set();
      chatImagePendingBubbles.set(anchor, queue);
      chatImageObserver.observe(anchor);
    }
    queue.add(card);
  }

  function syncChatImageMoreButton(gallery) {
    const remaining = gallery?._overflow?.length || 0;
    let btn = gallery.querySelector('.chat-image-more');
    if (remaining <= 0) { btn?.remove(); return; }
    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chat-image-more';
      gallery.append(btn);
    }
    btn.textContent = `Show ${remaining} more ${remaining === 1 ? 'image' : 'images'}`;
  }

  function expandChatImageOverflow(moreBtn) {
    const gallery = moreBtn.closest('.chat-image-gallery');
    const grid = gallery?.querySelector('.chat-image-grid');
    if (!gallery || !grid) return;
    const extras = gallery._overflow || [];
    gallery._overflow = [];
    moreBtn.remove();
    const frag = document.createDocumentFragment();
    const touchedGrids = new Set([grid]);
    const toHydrate = [];
    for (const item of extras) {
      if (item.card) {
        item.card.hidden = false;
        toHydrate.push(item.card);
        const parentGrid = item.card.closest('.chat-image-grid');
        if (parentGrid) touchedGrids.add(parentGrid);
      } else {
        const tmp = document.createElement('div');
        tmp.innerHTML = chatImageCardHtml({ file: item.file, ext: item.ext, label: item.label, explicit: false });
        const card = tmp.firstElementChild;
        frag.append(card);
        toHydrate.push(card);
      }
    }
    if (frag.childNodes.length) grid.append(frag);
    for (const card of toHydrate) observeChatImage(card, true);
    for (const g of touchedGrids) updateChatImageGridCount(g);
  }

  // ---------- Live image generation animation (Gemini & Codex imagegen) ----------
  const IMAGEGEN_SPARKLE_SVG = '<svg class="chat-image-gen-sparkle" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 1.2c.55 3.1 1.75 4.9 6.8 6.8-5.05 1.9-6.25 3.7-6.8 6.8-.55-3.1-1.75-4.9-6.8-6.8 5.05-1.9 6.25-3.7 6.8-6.8z"/></svg>';
  const liveImageGens = new Map();
  let imageGenTick = null;

  const isImageGenSubagent = (typeName, desc) => /image[-_ ]?gen/i.test(`${typeName || ''} ${desc || ''}`);
  function isImageGenTool(message) {
    if (!message) return false;
    if (message.imageGen === true) return true;
    const name = String(message.name || '').trim();
    if (/^(?:generate_?image|image_?gen(?:erate|eration)?|create_?image|make_?image)$/i.test(name)) return true;
    if (/^mcp__.*(?:image_?gen|generate_?image|nano_?banana|imagen|dalle)/i.test(name)) return true;
    if (toolKind(name) === 'shell') {
      const cmd = String(message.command || '');
      if (/(?:scripts[\\/])?image_gen\.py\b|\bgflow(?:-cli)?\b.*\b(?:gen|generate|create|run|batch)\b/i.test(cmd)) return true;
    }
    return false;
  }
  function extractGeneratedImagePath(text) {
    const raw = String(text || '');
    if (!raw) return '';
    const matches = [...raw.matchAll(/(?:file:\/\/)?((?:[A-Za-z]:[\\/]|\/|\.{1,2}[\\/]|[A-Za-z0-9_.-]+[\\/])[^\s"'`<>()[\]]+\.(?:png|jpe?g|webp|gif|avif))\b/gi)];
    for (let i = matches.length - 1; i >= 0; i -= 1) {
      const full = matches[i][0];
      const before = raw.slice(Math.max(0, matches[i].index - 8), matches[i].index);
      if (/https?:\/\/$/i.test(before)) continue;
      const parsed = parseLocalImageRef(full);
      if (parsed) return parsed.file;
    }
    return '';
  }
  function imageGenTitle(raw) {
    const text = String(raw || '').replace(/^\s*(?:generate|create|draw|render|make)\s+(?:a|an|the)?\s*(?:vivid,?\s*|cinematic,?\s*|high-?detail(?:ed)?,?\s*)*(?:picture|image|photo|illustration)\s+(?:of\s+)?(?:(?:a|an|the)\s+)?/i, '').replace(/\s+/g, ' ').trim();
    if (!text || /^image[\s_-]?generator$/i.test(text)) return '';
    const first = text.split(/[.!?\n]/)[0].trim();
    const capped = first.charAt(0).toUpperCase() + first.slice(1);
    return capped.length > 56 ? `${capped.slice(0, 55).trimEnd()}…` : capped;
  }
  function ensureImageGenTimer() {
    if (imageGenTick) return;
    imageGenTick = setInterval(() => {
      let active = 0;
      for (const entry of liveImageGens.values()) {
        if (entry.settled || !entry.card.isConnected) continue;
        active += 1;
        const sec = Math.max(0, Math.floor((Date.now() - entry.startedAt) / 1000));
        const timeEl = entry.card.querySelector('.chat-image-gen-time');
        if (timeEl) timeEl.textContent = sec > 0 ? `${sec}s` : '';
      }
      if (!active) { clearInterval(imageGenTick); imageGenTick = null; }
    }, 1000);
  }
  function floatLiveImageGenGrid(host) {
    if (!host) return;
    const grid = host.querySelector(':scope > .chat-image-grid.is-live-imagegen');
    if (!grid || !grid.querySelector('.chat-image-card.is-generating:not(.is-gen-error)')) return;
    host.append(grid);
    if (pendingEl.parentElement === host) host.append(pendingEl);
  }
  function cleanupImageGenGrid(grid) {
    if (!grid?.isConnected) return;
    const cards = grid.querySelectorAll(':scope > .chat-image-card');
    if (!cards.length) grid.remove();
    else updateChatImageGridCount(grid);
  }
  function startImageGen(key, { agent = '', label = '' } = {}) {
    if (!key || restoringHistory || liveImageGens.has(key)) return;
    clearEmptyState();
    const host = turnHost();
    let grid = host.querySelector(':scope > .chat-image-grid.is-live-imagegen');
    if (!grid) {
      grid = document.createElement('div');
      grid.className = 'chat-image-grid is-live-imagegen';
      grid.dataset.count = '1';
      const before = pendingEl.parentElement === host ? pendingEl : null;
      if (before) host.insertBefore(grid, before);
      else host.append(grid);
    }
    const shown = label || 'Generating image…';
    const card = document.createElement('figure');
    card.className = 'chat-image-card is-generating';
    card.dataset.imageGen = key;
    if (agent) card.dataset.agent = agent;
    card.dataset.label = shown;
    card.dataset.explicit = '1';
    card.innerHTML = `<div class="chat-image-head"><figcaption class="chat-image-caption" title="${escapeHtml(shown)}"><span class="chat-image-gen-dot" aria-hidden="true"></span><span>${escapeHtml(shown)}</span></figcaption><div class="chat-image-actions"></div></div><button type="button" class="chat-image-stage" aria-label="${escapeHtml(shown)}" aria-busy="true"><div class="chat-image-gen-canvas" aria-hidden="true"><div class="chat-image-gen-bloom"></div><div class="chat-image-gen-dots-wrap"><div class="chat-image-gen-dots"></div></div><span class="chat-image-gen-pill">${IMAGEGEN_SPARKLE_SVG}<span class="chat-image-gen-status">Generating</span><span class="chat-image-gen-time"></span></span></div></button>`;
    grid.append(card);
    updateChatImageGridCount(grid);
    liveImageGens.set(key, { card, grid, host, agent, startedAt: Date.now(), latestPath: '', settled: false });
    ensureImageGenTimer();
    scrollTranscriptToEnd();
  }
  function noteImageGenPath(key, text) {
    const entry = liveImageGens.get(key);
    if (!entry || entry.settled) return;
    const found = extractGeneratedImagePath(text);
    if (found) entry.latestPath = found;
  }
  function removeImageGen(key) {
    const entry = liveImageGens.get(key);
    if (!entry) return;
    entry.settled = true;
    liveImageGens.delete(key);
    const grid = entry.grid;
    entry.card.remove();
    cleanupImageGenGrid(grid);
  }
  function applyRevealedImage(card, { file, ext, label, uri, preview }) {
    const shown = label || (file ? baseName(file) : 'Generated image');
    const resolvedExt = ext || parseLocalImageRef(file)?.ext || 'png';
    if (file) card.dataset.path = file;
    card.dataset.ext = resolvedExt;
    card.dataset.label = shown;
    card.dataset.hydrated = '1';
    card.dataset.observed = '1';
    if (preview) card._preview = preview;
    const head = card.querySelector('.chat-image-head');
    if (head) {
      const cap = head.querySelector('.chat-image-caption');
      if (cap) { cap.textContent = shown; cap.title = shown; }
      const actions = head.querySelector('.chat-image-actions');
      if (actions && file) {
        const markBtn = canMarkupChatImage(resolvedExt)
          ? `<button type="button" class="chat-image-markup" title="Mark up &amp; answer" aria-label="Mark up ${escapeHtml(shown)}">${MARKUP_ICON}</button>`
          : '';
        actions.innerHTML = `${markBtn}<button type="button" class="chat-image-download" title="Download" aria-label="Download ${escapeHtml(shown)}">${DOWNLOAD_ICON}</button><button type="button" class="chat-image-popout" title="Open in VS Code" aria-label="Open ${escapeHtml(shown)} in VS Code">${OPEN_ICON}</button>`;
      }
    }
    const stage = card.querySelector('.chat-image-stage');
    if (stage) {
      stage.setAttribute('aria-label', `Preview ${shown}`);
      stage.removeAttribute('aria-busy');
      stage.classList.add('is-revealing');
      const canvas = stage.querySelector('.chat-image-gen-canvas');
      const img = document.createElement('img');
      img.className = 'chat-image-reveal';
      img.src = uri;
      img.alt = shown;
      img.draggable = false;
      if (canvas) {
        stage.insertBefore(img, canvas);
        setTimeout(() => { canvas.remove(); stage.classList.remove('is-revealing'); }, 520);
      } else {
        stage.replaceChildren(img);
        stage.classList.remove('is-revealing');
      }
    }
    card.classList.remove('is-generating', 'is-loading');
    card.classList.add('is-ready');
  }
  function resolveImageGen(key, { file = '', dataUri = '', label = '', error = false } = {}) {
    const entry = liveImageGens.get(key);
    if (!entry || entry.settled) return;
    entry.settled = true;
    const { card, grid } = entry;
    if (!card.isConnected) { liveImageGens.delete(key); return; }
    if (error && !file && !dataUri) {
      card.classList.add('is-gen-error');
      const status = card.querySelector('.chat-image-gen-status');
      if (status) status.textContent = 'Failed';
      const time = card.querySelector('.chat-image-gen-time');
      if (time) time.textContent = '';
      card.querySelector('.chat-image-stage')?.removeAttribute('aria-busy');
      return;
    }
    if (file) {
      entry.resolvedPath = file;
      const parsed = parseLocalImageRef(file);
      void loadPreview(file, { fallbackPaths: parseFallbackPaths(card.dataset.fallbackPaths) }).then((reply) => {
        if (!card.isConnected) return;
        if (!reply || reply.error || !reply.uri) { removeImageGen(key); return; }
        entry.preview = reply;
        applyRevealedImage(card, { file, ext: parsed?.ext || 'png', label: label || (card.dataset.label !== 'Generating image…' ? card.dataset.label : reply.name || baseName(file)), uri: reply.uri, preview: reply });
        updateChatImageGridCount(grid);
        scrollTranscriptToEnd();
      });
      return;
    }
    if (dataUri) {
      applyRevealedImage(card, { file: '', ext: 'png', label: label || (card.dataset.label !== 'Generating image…' ? card.dataset.label : 'Generated image'), uri: dataUri, preview: { uri: dataUri, name: label || 'Generated image' } });
      updateChatImageGridCount(grid);
      scrollTranscriptToEnd();
    }
  }
  function adoptLiveImageGen(bubble, explicitCard, file) {
    const turn = bubble.closest('.turn') || turnHost();
    const targetKey = normImageKey(file).toLowerCase();
    for (const [key, entry] of liveImageGens) {
      if (!entry.card.isConnected) { liveImageGens.delete(key); continue; }
      if ((entry.card.closest('.turn') || entry.host) !== turn) continue;
      const entryPath = normImageKey(entry.resolvedPath || entry.latestPath || entry.card.dataset.path).toLowerCase();
      if (entryPath && entryPath !== targetKey && entry.settled) continue;
      const preview = entry.preview || entry.card._preview || null;
      removeImageGen(key);
      if (preview?.uri) {
        applyRevealedImage(explicitCard, { file, ext: explicitCard.dataset.ext, label: explicitCard.dataset.label, uri: preview.uri, preview });
        claimPreviewDedup(bubble, explicitCard, preview);
        return true;
      }
      explicitCard.dataset.revealFromGen = '1';
      return false;
    }
    return false;
  }
  function hasResolvedLiveImageGen(bubble, file) {
    const turn = bubble.closest('.turn') || turnHost();
    const targetKey = normImageKey(file).toLowerCase();
    for (const entry of liveImageGens.values()) {
      if (!entry.card.isConnected || !entry.card.classList.contains('is-ready')) continue;
      if ((entry.card.closest('.turn') || entry.host) !== turn) continue;
      const entryPath = normImageKey(entry.resolvedPath || entry.card.dataset.path).toLowerCase();
      if (entryPath && entryPath === targetKey) return true;
    }
    return false;
  }
  function settleLiveImageGens(interrupted = false) {
    for (const [key, entry] of [...liveImageGens]) {
      if (!entry.card.isConnected) { liveImageGens.delete(key); continue; }
      if (entry.card.classList.contains('is-generating') && (!entry.card.classList.contains('is-gen-error') || interrupted)) {
        removeImageGen(key);
      } else if (!entry.card.classList.contains('is-generating')) {
        liveImageGens.delete(key);
      }
    }
    if (imageGenTick && ![...liveImageGens.values()].some((e) => !e.settled)) { clearInterval(imageGenTick); imageGenTick = null; }
  }

  function hydrateChatImages(bubble) {
    if (!bubble?.isConnected) return;
    const body = bubble.querySelector('.msg-body');
    if (!body) return;
    scopeRelativeFileBadges(body);
    const seen = new Set();
    let visibleBudget = CHAT_IMAGE_CAP;

    // 1. Explicit ![alt](path) cards placed directly between paragraphs.
    const explicitCards = [...body.querySelectorAll('.chat-image-card[data-explicit="1"]')];
    const explicitOverflow = [];
    for (const card of explicitCards) {
      const key = normImageKey(card.dataset.path);
      if (seen.has(key)) { card.remove(); continue; }
      seen.add(key);
      if (visibleBudget > 0) {
        visibleBudget -= 1;
        if (!card.dataset.hydrated && adoptLiveImageGen(bubble, card, card.dataset.path)) continue;
        observeChatImage(card);
      } else {
        card.hidden = true;
        explicitOverflow.push({ card });
      }
    }
    for (const grid of body.querySelectorAll('.chat-image-grid[data-inline-images="explicit"]')) {
      updateChatImageGridCount(grid);
    }

    // 2. Linked local image files ([before.png](...), etc.) embedded cleanly below the prose up to the 4-image cap.
    const autoCandidates = [];
    for (const badge of body.querySelectorAll('.file-badge')) {
      const ext = (badge.dataset.ext || '').toLowerCase();
      if (badge.dataset.line || !CHAT_IMAGE_EXTS.has(ext)) continue;
      const file = badge.dataset.path;
      const key = normImageKey(file);
      if (!key || seen.has(key) || hasResolvedLiveImageGen(bubble, file)) continue;
      seen.add(key);
      const label = badge.querySelector('span')?.textContent?.trim() || baseName(file);
      autoCandidates.push({ file, ext, label, fallbackPaths: parseFallbackPaths(badge.dataset.fallbackPaths) });
    }

    const totalAutoSig = autoCandidates.map((item) => item.file).join('\n') + '|' + explicitOverflow.length;
    let gallery = bubble.querySelector('.attachment-tile-shelf > .chat-image-gallery');
    if (!autoCandidates.length && !explicitOverflow.length) {
      gallery?.remove();
    } else if (!gallery || gallery.dataset.sig !== totalAutoSig) {
      if (!gallery) {
        gallery = document.createElement('div');
        gallery.className = 'chat-image-gallery';
        gallery.hidden = true;
        const grid = document.createElement('div');
        grid.className = 'chat-image-grid is-auto';
        grid.dataset.count = '0';
        gallery.append(grid);
        attachmentShelf(bubble).append(gallery);
      }
      gallery.dataset.sig = totalAutoSig;
      const grid = gallery.querySelector('.chat-image-grid');
      const existingKeys = new Set([...grid.querySelectorAll('.chat-image-card')].map((c) => normImageKey(c.dataset.path)));
      const dedupedKeys = gallery._dedupedPaths || null;
      let gridSlots = Math.max(0, visibleBudget - existingKeys.size);
      const overflow = [...explicitOverflow];
      for (const item of autoCandidates) {
        const key = normImageKey(item.file);
        if (existingKeys.has(key) || dedupedKeys?.has(key)) continue;
        if (gridSlots > 0) {
          gridSlots -= 1;
          const tmp = document.createElement('div');
          tmp.innerHTML = chatImageCardHtml({ file: item.file, ext: item.ext, label: item.label, explicit: false });
          const card = tmp.firstElementChild;
          if (item.fallbackPaths?.length) card.dataset.fallbackPaths = JSON.stringify(item.fallbackPaths);
          grid.append(card);
          observeChatImage(card);
        } else {
          overflow.push(item);
        }
      }
      gallery._overflow = overflow;
      syncChatImageMoreButton(gallery);
      updateChatImageGridCount(grid);
    }
    hydrateChatMedia(bubble);
  }

  // ---------- Inline chat media (audio/video players, PDF cards, CSV/TSV peeks) ----------
  const CHAT_MEDIA_CAP = 4;
  const chatMediaPendingBubbles = new WeakMap();
  const chatMediaObserver = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      chatMediaObserver.unobserve(target);
      const cards = chatMediaPendingBubbles.get(target);
      if (!cards) continue;
      chatMediaPendingBubbles.delete(target);
      for (const card of cards) hydrateSingleChatMedia(card);
    }
  }, { root: transcriptEl, rootMargin: PREVIEW_LOOKAHEAD });

  function updateChatMediaShelf(shelf) {
    if (!shelf) return;
    const visible = [...shelf.querySelectorAll(':scope > .chat-media-list > .chat-media-card:not([hidden])')].length;
    const moreBtn = shelf.querySelector('.chat-media-more');
    const hasMore = Boolean(moreBtn && !moreBtn.hidden);
    shelf.hidden = visible === 0 && !hasMore;
    watchAttachmentTiles(shelf.parentElement);
  }

  function syncChatMediaMoreButton(shelf) {
    const remaining = shelf?._overflow?.length || 0;
    let btn = shelf.querySelector('.chat-media-more');
    if (remaining <= 0) { btn?.remove(); return; }
    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chat-image-more chat-media-more';
      shelf.append(btn);
    }
    btn.textContent = `Show ${remaining} more ${remaining === 1 ? 'media file' : 'media files'}`;
  }

  function openPdfPageMarkup({ path: filePath, name, uri, pageNumber = 1, dataUrl = null } = {}) {
    if (!filePath || !window.attachmentMarkup) return;
    const launch = (snap) => {
      if (!snap?.dataUrl) { showToast(`Could not render PDF page for markup: ${baseName(filePath)}`, { error: true }); return; }
      const pNo = snap.pageNumber || pageNumber || 1;
      const shown = `${shownName(name) || baseName(filePath)} · p.${pNo}`;
      void window.attachmentMarkup.open({
        src: snap.dataUrl,
        name: shown,
        items: [],
        onDone: ({ dataUrl: outUrl, markup }) => {
          if (!outUrl || !markup?.items?.length) return;
          vscode.postMessage({ type: 'saveMarkup', chatId: currentChatId, path: filePath, data: outUrl, markup, source: 'chat', page: pNo });
          promptInput.focus();
        },
        onCancel: (reason) => { if (reason) showToast(reason, { error: true }); },
      });
    };
    if (dataUrl) { launch({ dataUrl, pageNumber }); return; }
    if (!uri || !window.attachmentPdf?.renderPage) { showToast(`Could not open PDF page for markup: ${baseName(filePath)}`, { error: true }); return; }
    void window.attachmentPdf.renderPage(uri, pageNumber, 1400).then(launch).catch(() => {
      showToast(`Could not render PDF page for markup: ${baseName(filePath)}`, { error: true });
    });
  }
  function openCadMarkup({ path: filePath, name, snap, source = 'chat' } = {}) {
    if (!filePath || !snap?.dataUrl || !window.attachmentMarkup) return;
    const shown = `${shownName(name) || baseName(filePath)} (${snap.cad?.format || 'CAD'})`;
    void window.attachmentMarkup.open({
      src: snap.dataUrl,
      name: shown,
      items: [],
      confirmLabel: 'Attach to Message',
      onDone: ({ dataUrl: outUrl, markup }) => {
        const finalUrl = outUrl || snap.dataUrl;
        const cleanMeta = markup || { width: snap.width, height: snap.height, items: [] };
        const has3d = Boolean(snap.cad?.selectedParts?.length || snap.cad?.regionCount || snap.cad?.measurements?.length || snap.cad?.paintedRegions?.length);
        if (!finalUrl || (!cleanMeta.items?.length && !has3d)) return;
        vscode.postMessage({ type: 'saveMarkup', chatId: currentChatId, path: filePath, data: finalUrl, markup: cleanMeta, cad: snap.cad, source });
        promptInput.focus();
      },
      onCancel: (reason) => { if (reason) showToast(reason, { error: true }); },
    });
  }
  function attachCadView({ path: filePath, name, snap, source = 'chat' } = {}) {
    if (!filePath || !snap?.dataUrl) return;
    const cleanMeta = { width: snap.width || 1280, height: snap.height || 800, items: [] };
    vscode.postMessage({ type: 'saveMarkup', chatId: currentChatId, path: filePath, data: snap.dataUrl, markup: cleanMeta, cad: snap.cad, source });
    promptInput.focus();
  }
  function answerCadSelection({ path: filePath, name, cad } = {}) {
    if (!cad) return;
    const shown = shownName(name) || baseName(filePath) || 'model';
    const kindLabel = cad.mode === '2d' ? 'layers' : 'parts';
    const bits = [];
    if (cad.selectedParts?.length) bits.push(`${kindLabel}: ${cad.selectedParts.join(', ')}`);
    if (cad.measurements?.length) bits.push(`measurements: ${cad.measurements.map((m) => `${m.label} ${m.text}`).join(', ')}`);
    if (cad.paintedRegions?.length) bits.push(`3D paint: ${cad.paintedRegions.map((p) => `${p.color} ${p.tool}${p.parts?.length ? ` on ${p.parts.join('/')}` : ''}`).join(', ')}`);
    if (cad.regionCount) bits.push(`${cad.regionCount} highlighted area`);
    const selText = bits.join('; ') || '3D selection';
    const quote = `CAD selection (${cad.format}): ${filePath || shown} — ${selText} (${cad.view}; bounds ${cad.bounds})`;
    addReplyQuote(quote, `${shown} · ${selText}`, { kind: 'cad', path: filePath });
  }
  function cadPreviewHooks({ path: filePath, name, source = 'chat', close } = {}) {
    return {
      ...(filePath && { onSaveReview: (review, revision) => savePreviewReview(filePath, revision, review) }),
      onAnswerSelection: (cad) => {
        close?.({ restoreFocus: false });
        answerCadSelection({ path: filePath, name, cad });
      },
      onAttachView: (snap) => {
        close?.({ restoreFocus: false });
        attachCadView({ path: filePath, name, snap, source });
      },
      onMarkup: window.attachmentMarkup ? (snap) => {
        close?.({ restoreFocus: false });
        openCadMarkup({ path: filePath, name, snap, source });
      } : null,
    };
  }
  function mediaHooks(card, reply) {
    return {
      openFile: (filePath) => vscode.postMessage({ type: 'openFile', path: filePath }),
      onDownload: (att) => downloadAttachment(att),
      onExpand: () => openChatAttachmentGallery(card, reply),
      onAnswerRange: ({ path: filePath, name, start, end, duration, startPct, endPct }) => {
        const fmt = window.inlineMedia?.formatTimePrecise || ((s) => `${s.toFixed(1)}s`);
        const span = duration > 0 ? `${fmt(start)}–${fmt(end)}` : `${Math.round((startPct || 0) * 100)}%–${Math.round((endPct || 0) * 100)}%`;
        const lenStr = duration > 0 ? ` (${Math.max(0.1, end - start).toFixed(1)}s)` : '';
        const shown = shownName(name) || baseName(filePath) || 'audio';
        addReplyQuote(`Audio clip: ${filePath || shown} @ ${span}${lenStr}`, `${shown} @ ${span}`, { kind: 'audio', path: filePath });
      },
      onMarkupPdf: (opts) => openPdfPageMarkup(opts),
      onMarkupCad: (opts) => openCadMarkup(opts),
      onAttachCad: (opts) => attachCadView(opts),
      onAnswerCad: (opts) => answerCadSelection(opts),
      onTranscode: (filePath) => loadPreview(filePath, { transcodeAudio: true }),
    };
  }

  function hydrateSingleChatMedia(card) {
    if (!card || !card.isConnected || card.dataset.hydrated || !window.inlineMedia) return;
    card.dataset.hydrated = '1';
    const file = card.dataset.path;
    const shelf = card.closest('.chat-media-shelf');
    const bubble = card.closest('.msg-assistant') || shelf;
    const list = shelf?.querySelector(':scope > .chat-media-list');
    const promoteOverflow = () => {
      if (shelf?._overflow?.length && list) {
        const next = shelf._overflow.shift();
        const nextCard = window.inlineMedia.buildCard(next);
        list.append(nextCard);
        observeChatMedia(nextCard);
        syncChatMediaMoreButton(shelf);
      }
    };
    void loadPreview(file, { fallbackPaths: parseFallbackPaths(card.dataset.fallbackPaths) }).then((reply) => {
      if (!card.isConnected) return;
      if (reply && !reply.error && reply.uri && claimPreviewDedup(bubble, card, reply)) {
        if (shelf) (shelf._dedupedPaths ||= new Set()).add(normImageKey(file));
        card.remove();
        promoteOverflow();
        updateChatMediaShelf(shelf);
        return;
      }
      const ok = window.inlineMedia.hydrateCard(card, reply, mediaHooks(card, reply));
      if (!ok) {
        card.remove();
        promoteOverflow();
      }
      updateChatMediaShelf(shelf);
    });
  }

  function observeChatMedia(card, immediate = false) {
    if (!card || card.dataset.observed) return;
    card.dataset.observed = '1';
    if (immediate) { hydrateSingleChatMedia(card); return; }
    const anchor = card.closest('.turn') || card;
    let queue = chatMediaPendingBubbles.get(anchor);
    if (!queue) {
      queue = new Set();
      chatMediaPendingBubbles.set(anchor, queue);
      chatMediaObserver.observe(anchor);
    }
    queue.add(card);
  }

  function expandChatMediaOverflow(moreBtn) {
    const shelf = moreBtn.closest('.chat-media-shelf');
    const list = shelf?.querySelector(':scope > .chat-media-list');
    if (!shelf || !list || !window.inlineMedia) return;
    const extras = shelf._overflow || [];
    shelf._overflow = [];
    moreBtn.remove();
    for (const item of extras) {
      const card = window.inlineMedia.buildCard(item);
      list.append(card);
      observeChatMedia(card, true);
    }
    updateChatMediaShelf(shelf);
  }

  function hydrateChatMedia(bubble) {
    if (!bubble?.isConnected || !window.inlineMedia) return;
    const body = bubble.querySelector('.msg-body');
    if (!body) return;
    const seen = new Set();
    const candidates = [];
    for (const badge of body.querySelectorAll('.file-badge')) {
      const ext = (badge.dataset.ext || '').toLowerCase();
      const kind = window.inlineMedia.kindForExt(ext);
      if (!kind) continue;
      const file = badge.dataset.path;
      const key = normImageKey(file);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const label = badge.querySelector('span')?.textContent?.trim() || baseName(file);
      candidates.push({ file, ext, label, kind, fallbackPaths: parseFallbackPaths(badge.dataset.fallbackPaths) });
    }
    const sig = candidates.map((item) => item.file).join('\n');
    let shelf = bubble.querySelector('.attachment-tile-shelf > .chat-media-shelf');
    if (!candidates.length) { shelf?.remove(); return; }
    if (shelf && shelf.dataset.sig === sig) return;
    if (!shelf) {
      shelf = document.createElement('div');
      shelf.className = 'chat-media-shelf';
      shelf.hidden = true;
      const list = document.createElement('div');
      list.className = 'chat-media-list';
      shelf.append(list);
      attachmentShelf(bubble).append(shelf);
    }
    shelf.dataset.sig = sig;
    const list = shelf.querySelector(':scope > .chat-media-list');
    const existingKeys = new Set([...list.querySelectorAll('.chat-media-card')].map((c) => normImageKey(c.dataset.path)));
    const dedupedKeys = shelf._dedupedPaths || null;
    let slots = Math.max(0, CHAT_MEDIA_CAP - existingKeys.size);
    const overflow = [];
    for (const item of candidates) {
      const key = normImageKey(item.file);
      if (existingKeys.has(key) || dedupedKeys?.has(key)) continue;
      if (slots > 0) {
        slots -= 1;
        const card = window.inlineMedia.buildCard(item);
        if (item.fallbackPaths?.length) card.dataset.fallbackPaths = JSON.stringify(item.fallbackPaths);
        list.append(card);
        observeChatMedia(card);
      } else {
        overflow.push(item);
      }
    }
    shelf._overflow = overflow;
    syncChatMediaMoreButton(shelf);
    updateChatMediaShelf(shelf);
  }

  function renderAssistantBody(bubble) {
    const body = bubble.querySelector('.msg-body');
    const raw = bubble.dataset.raw;
    let inc = bubble._incremental;
    if (restoringHistory || NO_INCREMENTAL.test(raw)) {
      bubble._incremental = null;
      body.replaceChildren(buildMessageBody(raw));
      hydrateChatImages(bubble);
      return;
    }
    if (!inc || inc.body !== body || !raw.startsWith(inc.prefix)) {
      inc = bubble._incremental = { body, prefix: '', cut: 0, count: 0 };
      body.replaceChildren();
    }
    const cut = stableCut(raw, inc.cut);
    while (body.childNodes.length > inc.count) body.lastChild.remove(); // the previous tail
    if (cut > inc.cut) {
      const stable = buildMessageBody(raw.slice(inc.cut, cut));
      inc.count += stable.childNodes.length;
      inc.cut = cut;
      inc.prefix = raw.slice(0, cut);
      body.appendChild(stable);
      hydrateChatImages(bubble);
    }
    if (raw.length > inc.cut) {
      body.appendChild(buildMessageBody(raw.slice(inc.cut)));
      scopeRelativeFileBadges(body);
    }
  }

  // A reply can span several bubbles (text, tool card, more text). The last one
  // is the answer: it gets the footer, and Copy takes just that text.
  let turnBubbles = [];
  let turnRoleName = null; // set only on the turn that handed this agent its role
  let turnModelLabel = null; // the running turn's model, from the host's routing message
  // "You've hit your usage limit" (Claude, Codex) / quota exhausted (Gemini): the turn stopped because
  // the plan ran out, so offer to send "continue" into this chat once that agent's limit resets.
  // Claude: "You've hit your session limit"; Codex: "You've hit your usage limit"; Gemini: "Quota exceeded" /
  // "You have exhausted your daily quota" / RESOURCE_EXHAUSTED.
  let limitHitThisTurn = false; // an upstream_error card already said so
  let restoringHistory = false; // old limit replies in a restored transcript get no button; only the last may
  let nextUserIndex = 0;
  let historyStart = 0;
  let historyUserStart = 0;
  let historyRequest = 0;
  let loadingHistory = false;
  let continueSentAfterLimit = false;
  function hasQueuedContinue(agent) {
    return continueSentAfterLimit || turnQueue.some(turn => /^\s*continue\s*[.!]?\s*$/i.test(turn.text)) || schedulerTasks.some(task => task.chatId === currentChatId && task.model === agent && ['pending', 'dispatched', 'interrupted'].includes(task.status) && /^\s*continue\s*[.!]?\s*$/i.test(task.prompt));
  }
  function offerContinueAtReset(host) {
    const agent = turnRoutedAgent || lastReplyAgent(); // routing can be missed (reload mid-turn): the reply's own label
    if (!host || !AGENT_IDS.includes(agent) || hasQueuedContinue(agent) || host.querySelector('.continue-at-reset')) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'continue-at-reset';
    btn.dataset.resetAgent = agent; // removed again once this provider's usage is back
    btn.innerHTML = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8.5" r="5.5"/><path d="M8 5.5v3l2 1.2"/></svg><span>Continue when ${AGENT_LABELS[agent] || agent} resets</span>`;
    btn.title = 'Sends "continue" into this chat automatically once the usage limit resets';
    btn.addEventListener('click', () => {
      pendingScheduleLabel = AGENT_LABELS[agent];
      vscode.postMessage({ type: 'scheduleTask', task: { model: agent, prompt: 'continue', dispatchTrigger: 'quota-reset', fromLimit: true, resumeHere: true }, attachments: [] });
      btn.disabled = true;
      btn.querySelector('span').textContent = 'Scheduled: "continue" sends when the limit resets';
    });
    host.append(btn);
  }

  function endAssistantTurn(at = new Date().toISOString()) {
    if (pendingAssistantBodies.size) {
      if (assistantRenderFrame) { cancelAnimationFrame(assistantRenderFrame); assistantRenderFrame = 0; }
      for (const bubble of pendingAssistantBodies) if (bubble.isConnected) renderAssistantBody(bubble);
      pendingAssistantBodies.clear();
    }
    settleTransientMarkers(restoringHistory ? currentTurnEl : null);
    for (const bubble of turnBubbles) {
      hydrateChatImages(bubble);
      const tail = bubble.querySelector('.msg-body > .chat-image-grid:last-child');
      const shelf = bubble.querySelector(':scope > .attachment-tile-shelf');
      if (tail && shelf) {
        tail.append(shelf);
        watchAttachmentTiles(tail);
      }
    }
    const last = turnBubbles[turnBubbles.length - 1];
    lastEndedAssistantBubble = last || null;
    if (last && !last.querySelector('.msg-actions')) {
      const answerBtn = iconAction(REPLY_ICON, 'Answer this message', () => {
        const source = last.closest('.turn')?.querySelector('.msg-agent-label, .turn-agent, .msg-role')?.textContent?.trim()?.split(/\s*[·•]\s*/)[0] || 'AI';
        addReplyQuote(last.dataset.raw.trim(), source, { bubble: last });
      });
      last.append(messageActions(at, () => last.dataset.raw.trim(), [answerBtn]));
    }
    const limitHit = limitHitThisTurn || isLimitNotice(last?.dataset.raw);
    const replied = turnRoutedAgent || lastReplyAgent();
    if (!restoringHistory && limitHit) continueSentAfterLimit = false;
    // Only when there is something to continue (the turn was cut off by the limit) and a reason to
    // wait: the usage display doesn't show headroom for that provider.
    // A notice that names its own reset time (agy: "Resets in 4h43m") beats the rail, which reads a different pool for Claude and GPT through agy.
    if (!restoringHistory && limitHit && (limitActive(last?.dataset.raw) ?? !hasHeadroom(replied))) offerContinueAtReset(last || turnHost());
    // The model's own answer is the freshest word on its usage: a limit reply turns scheduling on, a normal one off.
    const repliedLabel = turnModelLabel || [...transcriptEl.querySelectorAll('.msg-role[data-model-label]')].pop()?.dataset.modelLabel || null;
    const repliedModelId = replied === 'gemini' ? (modelIdForLabel(replied, repliedLabel) || (activeAgent === 'gemini' ? activeModelId : null)) : null;
    if (!restoringHistory && AGENT_IDS.includes(replied)) {
      const scope = limitScope(replied, repliedModelId);
      if (limitHit) limitHitAgents.add(scope);
      else {
        limitHitAgents.delete(scope);
        if (scope === replied) for (const entry of [...limitHitAgents]) if (entry.startsWith(`${replied}:`)) limitHitAgents.delete(entry);
      }
      refreshScheduleDefault();
    }
    limitHitThisTurn = false;
    turnBubbles = [];
    currentAssistantBubble = null;
  }

  let lastEndedAssistantBubble = null;

  /** Phase 3 Follow-through bar: shows per-item status from a combined turn and 1-click Re-queue for partial/blocked items. */
  const OUTCOME_GLYPHS = {
    done: ['Done', '<circle cx="8" cy="8" r="6"/><path d="m5.5 8.2 1.7 1.7 3.3-3.6"/>'],
    partial: ['Partly done', '<circle cx="8" cy="8" r="6"/><path d="M8 2a6 6 0 0 0 0 12z" fill="currentColor" stroke="none"/>'],
    blocked: ['Blocked', '<circle cx="8" cy="8" r="6"/><path d="m5.9 5.9 4.2 4.2m0-4.2-4.2 4.2"/>'],
  };
  function appendCombinedOutcomeBar(hostBubble, outcome) {
    if (!hostBubble || !outcome || !Array.isArray(outcome.items) || !outcome.items.length) return;
    hostBubble.querySelector('.combined-outcome-bar')?.remove();
    const bar = document.createElement('div');
    bar.className = 'combined-outcome-bar';
    const count = (status) => outcome.items.filter((i) => i.status === status).length;
    const unfinished = outcome.items.filter((i) => (i.status === 'partial' || i.status === 'blocked') && i.source);

    const head = document.createElement('div');
    head.className = 'combined-outcome-head';
    const title = document.createElement('span');
    title.className = 'combined-outcome-title';
    title.textContent = 'Combined turn';
    const summary = document.createElement('span');
    summary.className = 'combined-outcome-summary';
    const parts = [['done', 'done'], ['partial', 'partly done'], ['blocked', 'blocked']]
      .map(([status, label]) => (count(status) ? `${count(status)} ${label}` : ''))
      .filter(Boolean);
    summary.textContent = unfinished.length ? parts.join(', ') : `all ${count('done') || outcome.items.length} done`;
    title.append(summary);
    head.append(title);

    if (unfinished.length > 1) {
      const allBtn = document.createElement('button');
      allBtn.type = 'button';
      allBtn.className = 'combined-outcome-requeue is-all';
      allBtn.textContent = `Re-queue ${unfinished.length} unfinished`;
      allBtn.addEventListener('click', () => {
        vscode.postMessage({ type: 'requeueCombinedItems', chatId: currentChatId, sources: unfinished.map((item) => item.source) });
        allBtn.disabled = true;
        allBtn.textContent = 'Re-queued';
        bar.querySelectorAll('.combined-outcome-requeue:not(.is-all)').forEach((btn) => { btn.disabled = true; btn.textContent = 'Re-queued'; });
      });
      head.append(allBtn);
    }
    bar.append(head);

    const list = document.createElement('div');
    list.className = 'combined-outcome-list';
    for (const item of outcome.items) {
      const itemNum = item.number ?? item.index ?? '?';
      const status = item.status || 'unknown';
      const row = document.createElement('div');
      row.className = `combined-outcome-item is-${status}`;
      const glyph = document.createElement('span');
      glyph.className = `combined-outcome-status is-${status}`;
      const [label, paths] = OUTCOME_GLYPHS[status] || ['', ''];
      glyph.title = label;
      glyph.setAttribute('role', 'img');
      glyph.setAttribute('aria-label', label || status);
      glyph.innerHTML = paths ? queueSvg(paths) : '';
      const preview = document.createElement('span');
      preview.className = 'combined-outcome-text';
      const labelText = item.source?.text
        ? item.source.text.replace(/\s+/g, ' ').trim()
        : (item.note || item.files || item.verification || `Item ${itemNum}`);
      preview.textContent = labelText.length > 110 ? `${labelText.slice(0, 107)}…` : labelText;
      preview.title = [item.source?.text || '', item.note || '', item.files ? `Files: ${item.files}` : '', item.verification ? `Verify: ${item.verification}` : ''].filter(Boolean).join('\n');
      row.append(glyph, preview);
      if ((status === 'partial' || status === 'blocked') && item.source) {
        const rq = document.createElement('button');
        rq.type = 'button';
        rq.className = 'combined-outcome-requeue';
        rq.textContent = 'Re-queue';
        rq.title = `Re-queue item ${itemNum} as its own prompt`;
        rq.addEventListener('click', () => {
          vscode.postMessage({ type: 'requeueCombinedItems', chatId: currentChatId, sources: [item.source] });
          rq.disabled = true;
          rq.textContent = 'Re-queued';
        });
        row.append(rq);
      } else {
        row.append(document.createElement('span'));
      }
      list.append(row);
    }
    bar.append(list);
    hostBubble.append(bar);
  }

  // ---------- "Worked for 4m 12s": a finished turn folds its steps away ----------
  // While a turn runs, its tool cards and in-between text stream in as usual.
  // When it ends, everything between your message and the answer moves into
  // one collapsed row; clicking it shows the steps again.
  let turnAnchor = null; // the user message that started the running turn
  let turnStartedAt = 0;
  const CHEVRON = '<svg class="work-chevron" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m6 3.5 4.5 4.5L6 12.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  function formatDuration(ms) {
    const total = Math.max(1, Math.round(ms / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    return h ? `${h}h ${m}m` : m ? `${m}m${s ? ` ${s}s` : ''}` : `${s}s`;
  }

  function workSummary(label, steps = [], { thoughtSteps = false, priorSteps = false, count = steps.length } = {}) {
    const block = document.createElement('details');
    block.className = `work-summary${steps.length ? '' : ' is-empty'}${thoughtSteps ? ' is-thought-steps' : ''}${priorSteps ? ' is-prior-steps' : ''}`;
    if (steps.length) block.dataset.stepCount = String(count);
    const summary = document.createElement('summary');
    summary.innerHTML = `<span class="work-label"></span>${steps.length ? CHEVRON : ''}`;
    summary.firstChild.textContent = label;
    if (!steps.length) summary.tabIndex = -1;
    const body = document.createElement('div');
    body.className = 'work-steps';
    body.append(...steps);
    block.append(summary, body);
    return block;
  }

  const TOOL_STEP = '.tool-card:not(.tool-todo), .approval-card, .question-card';
  const CHECKPOINT = '.thought-fold, .tool-todo';
  const STEP = '.tool-card, .thought-fold, .work-summary.is-thought-steps, .work-summary.is-prior-steps, .approval-card, .question-card';
  function effectiveDetailLevel() { return Number(document.body.dataset.detailLevel) || currentDetailLevel; }
  function stepCountOf(el) {
    return el.matches('.work-summary.is-thought-steps, .work-summary.is-prior-steps')
      ? (Number(el.dataset.stepCount) || 1)
      : 1;
  }

  function closeThoughtCleanly(el) {
    if (!el.matches('.thought-fold') || !el.open) return;
    el.open = false;
    el.classList.remove('is-closing');
    const body = el.querySelector('.thought-body');
    if (body) body.style.maxHeight = '';
  }

  function unwrapPriorThoughtFolds(root = transcriptEl) {
    if (!root) return;
    const wraps = root.matches?.('.work-summary.is-prior-steps') ? [root] : [...root.querySelectorAll('.work-summary.is-prior-steps')];
    for (const wrap of wraps) {
      const body = wrap.querySelector(':scope > .work-steps');
      if (body) wrap.before(...body.children);
      wrap.remove();
    }
  }

  function syncPriorThoughtFolds(root = transcriptEl) {
    if (!root || (!root.matches?.('.work-summary.is-prior-steps') && !root.querySelector?.('.thought-fold, .work-summary.is-prior-steps'))) return;
    if (effectiveDetailLevel() >= 4) {
      unwrapPriorThoughtFolds(root);
      return;
    }
    const PRIOR_STEP = '.tool-card:not(.tool-todo), .thought-fold, .work-summary.is-thought-steps, .work-summary.is-prior-steps, .approval-card, .question-card';
    const hosts = root === transcriptEl ? [...transcriptEl.querySelectorAll('.turn'), transcriptEl] : [root];
    const waiting = new Set(pendingCards.values());
    for (const host of hosts) {
      if (!host?.isConnected) continue;
      dropStepStrips(host); // the strip is re-made from the cards afterwards
      const children = [...host.children];
      let start = 0;
      while (start < children.length) {
        let end = children.findIndex((el, idx) => idx >= start && el.matches('.msg-assistant'));
        if (end < 0) end = children.length;
        const span = children.slice(start, end);
        const lastThoughtIdx = span.findLastIndex((el) => el.matches('.thought-fold'));
        if (lastThoughtIdx > 0) {
          let run = [];
          const flushRun = (beforeNode) => {
            if (!run.length) return;
            const prior = run;
            run = [];
            if (prior.length === 1 && prior[0].matches('.work-summary.is-thought-steps, .work-summary.is-prior-steps')) return;
            if (prior[0].matches('.work-summary.is-prior-steps')) {
              const wrap = prior[0];
              const body = wrap.querySelector(':scope > .work-steps');
              let added = 0;
              for (const el of prior.slice(1)) {
                closeThoughtCleanly(el);
                if (el.matches('.work-summary.is-prior-steps')) {
                  added += Number(el.dataset.stepCount) || 1;
                  const inner = el.querySelector(':scope > .work-steps');
                  if (inner) body.append(...inner.children);
                  el.remove();
                } else {
                  added += stepCountOf(el);
                  body.append(el);
                }
              }
              const total = (Number(wrap.dataset.stepCount) || 0) + added;
              wrap.dataset.stepCount = String(total);
              const lbl = wrap.querySelector(':scope > summary .work-label');
              if (lbl) lbl.textContent = `${total} step${total === 1 ? '' : 's'}`;
              return;
            }
            const flat = [];
            for (const el of prior) {
              closeThoughtCleanly(el);
              if (el.matches('.work-summary.is-prior-steps')) {
                const inner = el.querySelector(':scope > .work-steps');
                if (inner) flat.push(...inner.children);
                el.remove();
              } else {
                flat.push(el);
              }
            }
            const total = flat.reduce((sum, el) => sum + stepCountOf(el), 0);
            host.insertBefore(workSummary(`${total} step${total === 1 ? '' : 's'}`, flat, { priorSteps: true, count: total }), beforeNode);
          };
          for (let i = 0; i < lastThoughtIdx; i++) {
            const el = span[i];
            if (el === pendingEl) continue;
            if (el.matches(PRIOR_STEP) && !el.matches('.is-running, .is-live') && !waiting.has(el)) {
              run.push(el);
            } else {
              flushRun(el);
            }
          }
          flushRun(span[lastThoughtIdx]);
        }
        start = end + 1;
      }
    }
  }

  function foldToolSteps(host = turnHost()) {
    dropStepStrips(host);
    const steps = [];
    for (let el = host.lastElementChild; el; el = el.previousElementSibling) {
      if (el === pendingEl) continue;
      if (!el.matches(TOOL_STEP) || el.matches('.is-running')) break;
      steps.unshift(el);
    }
    const waiting = new Set(pendingCards.values());
    if (!steps.length || steps.some((el) => waiting.has(el))) return;
    const next = steps[steps.length - 1].nextElementSibling;
    host.insertBefore(workSummary(`${steps.length} step${steps.length === 1 ? '' : 's'}`, steps, { thoughtSteps: true }), next);
  }
  function foldSteps(host = turnHost()) {
    dropStepStrips(host);
    const steps = [];
    for (let el = host.lastElementChild; el; el = el.previousElementSibling) {
      if (el === pendingEl) continue;
      if (!el.matches(STEP) || el.matches('.is-running, .is-live')) break;
      steps.unshift(el);
    }
    const waiting = new Set(pendingCards.values());
    if (!steps.length || steps.some((el) => waiting.has(el))) return;

    const foldSlice = (slice, beforeNode) => {
      if (!slice.length) return;
      const expanded = [];
      for (const el of slice) {
        if (el.matches('.work-summary.is-prior-steps')) {
          const inner = el.querySelector(':scope > .work-steps');
          if (inner) expanded.push(...inner.children);
          el.remove();
        } else {
          expanded.push(el);
        }
      }
      slice = expanded;
      if (!slice.length) return;
      const hasThoughtGroups = slice.some((el) => el.matches('.work-summary.is-thought-steps'));
      const lastCheckpointIndex = slice.findLastIndex((el) => el.matches(CHECKPOINT));
      if (hasThoughtGroups && lastCheckpointIndex >= 0 && lastCheckpointIndex < slice.length - 1) {
        const trailing = slice.slice(lastCheckpointIndex + 1);
        if (trailing.every((el) => el.matches(TOOL_STEP))) {
          const bundle = workSummary(`${trailing.length} step${trailing.length === 1 ? '' : 's'}`, trailing, { thoughtSteps: true });
          slice.splice(lastCheckpointIndex + 1, trailing.length, bundle);
        }
      }
      for (const el of slice) {
        if (el.matches(CHECKPOINT) && el.open) {
          el.open = false;
          el.classList.remove('is-closing');
          const body = el.querySelector('.thought-body, .tool-body');
          if (body) body.style.maxHeight = '';
        }
      }
      const total = slice.reduce((sum, el) => sum + stepCountOf(el), 0);
      host.insertBefore(workSummary(`${total} step${total === 1 ? '' : 's'}`, slice, { count: total }), beforeNode);
    };

    const lastTodoIndex = steps.findLastIndex((el) => el.matches('.tool-todo'));
    if (lastTodoIndex >= 0) {
      const lastTodo = steps[lastTodoIndex];
      const next = steps[steps.length - 1].nextElementSibling;
      foldSlice(steps.slice(0, lastTodoIndex), lastTodo);
      if (!lastTodo.dataset.userCollapsed) {
        lastTodo.open = true;
        lastTodo.classList.remove('is-closing');
        const body = lastTodo.querySelector('.tool-body');
        if (body) body.style.maxHeight = '';
        ensureToolView(lastTodo);
      }
      foldSlice(steps.slice(lastTodoIndex + 1), next);
      return;
    }

    const next = steps[steps.length - 1].nextElementSibling;
    foldSlice(steps, next);
  }

  function collapseTurn(anchor, ms) {
    if (!anchor?.isConnected) return;
    const turn = anchor.closest('.turn');
    if (turn) {
      turn.classList.add('is-done');
      turn.dataset.agent ||= turn.querySelector('.msg-role')?.dataset.agent || '';
      if (turn === currentTurnEl) currentTurnEl = null;
    }
    foldSteps(anchor.parentElement);
    openTodo = null;
    if (ms > 0) {
      const role = anchor.parentElement?.querySelector(':scope > .msg-role');
      (role || anchor).after(workSummary(`Worked for ${formatDuration(ms)}`));
    }
  }

  // Tool cards, matched to their result by toolId (Claude tool_use id, Codex
  // item id, agy step) so parallel or interleaved tools never cross wires.
  const toolCards = new Map();
  const SHELL_TOOLS = /^(bash|powershell|shell|run_command|command_execution|(?:read|write|list)_(?:bash|powershell))$/i;
  const EDIT_TOOLS = /^(edit|write|multiedit|notebookedit|write_to_file|write_file|(multi_)?replace_file_content|file_change|edit_file|create_file)$/i;
  const READ_TOOLS = /^(read|view_file|view_file_outline|view|list_dir|view_content|read_file)$/i;
  const SEARCH_TOOLS = /^(glob|grep|grep_search|find_by_name|search_in_file|find_file)$/i;
  const WEB_TOOLS = /^(web_?(fetch|search)|search_?web|read_?url_?content|read_?browser_?page|browser_?page|browser_?subagent|open_?browser_?url)$/i;
  const TASK_TOOLS = /^(manage_?task)$/i;
  const AGENT_TOOLS = /^(agent|task|invoke_?subagent|manage_?subagents|define_?subagent|swarm|run_?workflow)$/i;

  // Classify at render time so saved chats and the agents viewer get the same cards.
  // Claude has Skill/Read; Codex reads through its shell; Antigravity uses view_file.
  function loadedSkillNames(name, command = '') {
    if (/^(skill|load[ _-]?skill)$/i.test(name)) return command ? [command] : [];
    let reads = [];
    if (/^(read|view_file|read_file|view_content)$/i.test(name)) reads = [command];
    else if (SHELL_TOOLS.test(name)) {
      const shell = command.replace(/^.*?\s-(?:Command|c|lc)\s+(['"])([\s\S]*)\1\s*$/i, '$2');
      reads = [...shell.matchAll(/(?:^|[;&|\n])\s*(?:Get-Content|cat|head|tail|more|type|sed\s+-n)\s+([^;&|\n]*)/gi)].map(match => match[1]);
    }
    const skills = reads.flatMap(read => [...read.replace(/\\+/g, '/').matchAll(/(?:^|\/)([^/"'\r\n*?<>|;]+)\/SKILL\.md(?=$|[\s"'`,)])/gi)].map(match => match[1].trim()));
    if (!skills.length && reads.some(read => /^SKILL\.md$/i.test(read.trim()))) skills.push('SKILL.md');
    return [...new Set(skills)];
  }

  function toolKind(name) {
    const raw = String(name || '').trim();
    if (TASK_TOOLS.test(raw)) return 'task';
    if (SHELL_TOOLS.test(raw)) return 'shell';
    if (EDIT_TOOLS.test(raw)) return 'edit';
    if (READ_TOOLS.test(raw)) return 'read';
    if (WEB_TOOLS.test(raw)) return 'web';
    if (SEARCH_TOOLS.test(raw)) return 'search';
    if (AGENT_TOOLS.test(raw)) return 'agent';
    // The rarer tools each get a glyph; anything still unknown keeps the clock.
    for (const [kind, pattern] of TOOL_PATTERNS) if (pattern.test(raw)) return kind;
    return 'other';
  }
  const TOOL_PATTERNS = [
    ['task', /^(manage_?task)$/i],
    ['handback', /^subagent_?handback$/i],
    ['message', /^(send_?message|push_?notification)$/i],
    ['web', /^(web_?(fetch|search)|search_?web|read_?url_?content|read_?browser_?page|browser_?page|browser_?subagent|open_?browser_?url)$/i],
    ['image', /^(generate_?image|image_?generate)$/i],
    ['question', /^(ask_?question|ask_?user(?:_?question)?|ask_?followup_?question)$/i],
    ['todo', /^(todowrite|task(create|update|list|get)|update_plan|update_?steps|update_?todo)$/i],
    ['plan', /^((enter|exit)planmode|plan)$/i],
    ['skill', /^(skill|load[ _-]?skill)$/i],
    ['schedule', /^(schedule|cron(create|delete|list)|schedulewakeup)$/i],
    ['monitor', /^(monitor|bashoutput|taskoutput)$/i],
    ['stop', /^(taskstop|killshell|kill_bash)$/i],
    ['plug', /^(mcp__|toolsearch$|listmcpresources$|readmcpresource$)/i],
    ['worktree', /^(enter|exit)worktree$/i],
    ['remote', /^remotetrigger$/i],
  ];

  function toolDisplayName(name, kind) {
    const raw = String(name || '').trim();
    const clean = raw.toLowerCase().replace(/[-_]/g, '');

    if (kind === 'skill') return 'Load Skill';
    if (kind === 'shell') return 'Run';
    if (kind === 'edit') return 'Edit';
    if (kind === 'read' || /^(viewfile|viewfileoutline|readfile|view|read|listdir|viewcontent)$/i.test(clean)) return 'View';
    if (/^(searchweb|websearch)$/i.test(clean)) return 'Web Search';
    if (/^(readurlcontent|webfetch|openbrowserurl)$/i.test(clean)) return 'Web Fetch';
    if (/^(readbrowserpage|browserpage|browsersubagent)$/i.test(clean)) return 'Browser';
    if (/^(managetask)$/i.test(clean)) return 'ManageTask';
    if (/^(managesubagents)$/i.test(clean)) return 'ManageSubagents';
    if (/^(definesubagent)$/i.test(clean)) return 'DefineSubagent';
    if (/^(invokesubagent)$/i.test(clean)) return 'Subagent';
    if (/^(swarm)$/i.test(clean)) return 'Swarm';
    if (/^(runworkflow)$/i.test(clean)) return 'Workflow';
    if (/^(sendmessage|pushnotification)$/i.test(clean)) return 'Message';
    if (/^(subagenthandback|handback)$/i.test(clean)) return 'Handback';
    if (/^(generateimage|imagegenerate)$/i.test(clean)) return 'Image';
    if (kind === 'question') return 'Question';
    if (/^(schedule|schedulewakeup|croncreate|crondelete|cronlist)$/i.test(clean)) return 'Schedule';
    if (/^(grepsearch|searchinfile|grep)$/i.test(clean)) return 'Grep';
    if (/^(findbyname|findfile|glob)$/i.test(clean)) return 'Glob';
    if (/^(todowrite|taskcreate|taskupdate|tasklist|taskget|updateplan|updatetodo)$/i.test(clean)) return 'Todo';
    if (/^(enterplanmode|exitplanmode|plan)$/i.test(clean)) return 'Plan';
    if (/^(monitor|bashoutput|taskoutput)$/i.test(clean)) return 'Monitor';
    if (/^(taskstop|killshell|killbash)$/i.test(clean)) return 'Stop';
    if (/^(enterworktree|exitworktree)$/i.test(clean)) return 'Worktree';
    if (/^(remotetrigger)$/i.test(clean)) return 'Remote';
    if (/^mcp__/i.test(raw)) return raw.slice(5).replace('__', ' · ');
    if (raw.includes('_') || raw.includes('-')) {
      return raw.split(/[-_]+/).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
    }
    return raw || 'Tool';
  }

  const lineIcon = (body) => `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  const TOOL_ICONS = {
    shell: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3 4.5 6.5 8 3 11.5M8 11.5h5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    edit: PENCIL_SVG,
    search: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="7" cy="7" r="4.25" stroke="currentColor" stroke-width="1.5"/><path d="m10.2 10.2 3.3 3.3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
    read: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M1.75 8S4.25 3.5 8 3.5 14.25 8 14.25 8 11.75 12.5 8 12.5 1.75 8 1.75 8z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><circle cx="8" cy="8" r="2" stroke="currentColor" stroke-width="1.5"/></svg>',
    task: lineIcon('<rect x="3" y="3" width="10" height="10.5" rx="1.5"/><path d="M6 1.75h4v2.5H6z"/><path d="m5.5 8 1.8 1.8 3.2-3.2"/>'),
    other: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="5.5" stroke="currentColor" stroke-width="1.5"/><path d="M8 5.5v3l2 1.2" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
    // The composer's agents chip robot (extension.js #agentsBtn), so the step and the chip read as one thing.
    agent: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="3" y="5" width="10" height="8" rx="2.5" stroke="currentColor" stroke-width="1.3"/><path d="M8 5V2.75" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/><circle cx="8" cy="2.25" r="0.9" fill="currentColor"/><circle cx="6.1" cy="8.75" r="1" fill="currentColor"/><circle cx="9.9" cy="8.75" r="1" fill="currentColor"/><path d="M1.75 8.25v2M14.25 8.25v2" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>',
    handback: lineIcon('<path d="M6.25 3.75 2.5 7.5l3.75 3.75"/><path d="M2.5 7.5h6.75a4.25 4.25 0 0 1 4.25 4.25v.75"/>'), // a reply arrow: the subagent's answer coming back
    message: lineIcon('<path d="M14 2 2 6.8l4.6 2 2 4.6z"/><path d="M6.6 8.8 14 2"/>'),
    web: lineIcon('<circle cx="8" cy="8" r="5.5"/><ellipse cx="8" cy="8" rx="2.4" ry="5.5"/><path d="M2.5 8h11"/>'),
    image: lineIcon('<rect x="2.5" y="2.5" width="11" height="11" rx="2"/><circle cx="5.75" cy="5.75" r="1.25"/><path d="m13.5 11-3.5-3.5-5.5 5.5"/>'),
    question: lineIcon('<circle cx="8" cy="8" r="5.5"/><path d="M6.5 6.25a1.5 1.5 0 0 1 2.8.75c0 1-1.3 1.5-1.3 2.5M8 12.25v.1"/>'),
    todo: lineIcon('<path d="m2.5 4.5 1.2 1.2 2-2.4M2.5 10.5l1.2 1.2 2-2.4M8 5h5.5M8 11h5.5"/>'),
    plan: lineIcon('<rect x="3.5" y="3" width="9" height="10.5" rx="1.5"/><rect x="6" y="1.75" width="4" height="2.5" rx="0.8"/><path d="M6 8h4M6 10.5h2.5"/>'),
    skill: lineIcon('<path d="M8 2c.4 3 1.4 4.6 6 6-4.6 1.4-5.6 3-6 6-.4-3-1.4-4.6-6-6 4.6-1.4 5.6-3 6-6z"/>'),
    schedule: lineIcon('<rect x="2.5" y="3.5" width="11" height="10" rx="2"/><path d="M2.5 7h11M5.5 2v3M10.5 2v3"/>'),
    monitor: lineIcon('<path d="M1.75 8h3l1.5-4 3 8 1.5-4h3.5"/>'),
    stop: lineIcon('<circle cx="8" cy="8" r="5.5"/><rect x="6" y="6" width="4" height="4" rx="0.8" fill="currentColor"/>'),
    plug: lineIcon('<path d="M6 2.5v3M10 2.5v3M4.5 5.5h7V8a3.5 3.5 0 0 1-7 0zM8 11.5V14"/>'),
    worktree: lineIcon('<circle cx="4.5" cy="4" r="1.5"/><circle cx="4.5" cy="12" r="1.5"/><circle cx="11.5" cy="6" r="1.5"/><path d="M4.5 5.5v5M11.5 7.5c0 2.5-3 2-7 3.5"/>'),
    remote: lineIcon('<path d="M9 2 3.5 9H7.5L7 14l5.5-7h-4z"/>'),
  };
  // A tool that only waits: a Monitor/TaskOutput poll, or a shell that is just a sleep. Returns the seconds a leading
  // `sleep N` promises (0 when unknown), or null when the tool does real work.
  function waitSeconds(kind, command) {
    const shell = String(command || '').replace(/^.*?\s-(?:Command|c|lc)\s+(['"])([\s\S]*)\1\s*$/i, '$2');
    const sleep = shell.match(/^\s*(?:sleep|start-sleep)\s+(?:-s(?:econds)?\s+)?(\d+(?:\.\d+)?)\s*([smh]?)\s*(?:;|$)/i);
    if (kind !== 'monitor' && !(sleep && !shell.slice(sleep[0].length).trim())) return null;
    return sleep ? Math.round(Number(sleep[1]) * { s: 1, m: 60, h: 3600 }[sleep[2].toLowerCase() || 's']) : 0;
  }
  // What a tool card can show or open (tool-targets.js): a viewed picture previews in the lightbox, a read or edited file
  // opens in the editor, a fetched page in the browser, and the paths in a Grep or Glob result open on click.
  const PEEK_ICONS = {
    image: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.75 8S4.25 3.5 8 3.5 14.25 8 14.25 8 11.75 12.5 8 12.5 1.75 8 1.75 8z"/><circle cx="8" cy="8" r="2"/></svg>',
    audio: FILE_ICONS.audio,
    video: FILE_ICONS.video,
    file: OPEN_ICON,
    url: OPEN_ICON,
  };
  const PEEK_TITLES = { image: 'Preview picture', audio: 'Play audio', video: 'Play video', file: 'Open in editor', url: 'Open in browser' };
  const previewCache = new Map(); // path -> the host's reply, so a second look is instant
  const previewWaiting = new Map(); // requestId -> callbacks
  let previewSeq = 0;
  const baseName = (file) => String(file).split(/[\\/]/).pop();
  function loadPreview(file, opts = false) {
    const officeLayout = typeof opts === 'object' ? Boolean(opts?.officeLayout) : Boolean(opts);
    const transcodeAudio = typeof opts === 'object' ? Boolean(opts?.transcodeAudio) : false;
    const fallbackPaths = typeof opts === 'object' && Array.isArray(opts?.fallbackPaths) ? opts.fallbackPaths.filter((v) => typeof v === 'string' && v) : [];
    if (!officeLayout && !transcodeAudio && previewCache.has(file)) return Promise.resolve(previewCache.get(file));
    return new Promise((resolve) => {
      const requestId = `peek-${++previewSeq}`;
      const onImageSize = opts?.onImageSize;
      // A video the editor cannot play is converted on the host first (WebM/MKV re-encode): give it time.
      const isVideo = /\.(?:webm|mkv|avi|wmv|flv|mov|mp4|m4v|ogv|3gp)$/i.test(String(file));
      const timer = setTimeout(() => { previewWaiting.delete(requestId); resolve({ error: 'The preview took too long' }); }, officeLayout ? 50000 : isVideo ? 300000 : 15000);
      previewWaiting.set(requestId, {
        onImageSize,
        finish(reply) {
          clearTimeout(timer);
          if (!reply.error && !officeLayout) { previewCache.set(file, reply); if (previewCache.size > 20) previewCache.delete(previewCache.keys().next().value); }
          resolve(reply);
        },
      });
      vscode.postMessage({ type: 'previewFile', path: file, requestId, ...(onImageSize ? { imageSize: true } : {}), ...(fallbackPaths.length ? { fallbackPaths } : {}), ...(officeLayout ? { officeLayout: true } : {}), ...(transcodeAudio ? { transcodeAudio: true } : {}) });
    });
  }
  // Composer attachments point at the original file; a clip the editor cannot decode gets the host's playable copy.
  window.attachmentDocs?.setPlayableResolver?.((file) => loadPreview(file).then((reply) => reply?.uri || null));
  function peek(target, trigger = null) {
    if (!target) return;
    if (target.type === 'url') { vscode.postMessage({ type: 'openUrl', url: target.value }); return; }
    if (target.type === 'file') { vscode.postMessage({ type: 'openFile', path: target.value, line: target.line }); return; }
    trigger?.classList.add('is-loading');
    void loadPreview(target.value).then((reply) => {
      trigger?.classList.remove('is-loading');
      if (reply.error) { showToast(`${reply.error}: ${baseName(target.value)}`, { error: true }); return; }
      const label = reply.name || baseName(target.value);
      if ((target.type === 'audio' || target.type === 'video') && window.attachmentDocs?.viewer) {
        const attachment = { uri: reply.uri, name: label, path: reply.path || target.value, size: reply.size, mime: reply.mime || `${target.type}/*` };
        openLightbox(reply.uri, label, false, attachment, null, {
          viewer: window.attachmentDocs.viewer(attachment, label, window.inlineMedia?.formatBytes || (() => '')),
          openPath: reply.path || target.value,
        });
        return;
      }
      openLightbox(reply.uri, label, false, { uri: reply.uri, name: reply.name }, null, { openPath: reply.path });
    });
  }
  // Grep and Glob results: each line that names a file opens it (at its line), a picture previews.
  function linkifyResults(body, text) {
    const targets = window.toolTargets?.resultTargets(text) || [];
    if (!targets.some(Boolean)) return;
    const lines = text.split('\n');
    const nodes = [];
    lines.forEach((line, index) => {
      const target = targets[index];
      if (target) {
        const hit = document.createElement('span');
        hit.className = 'tool-hit'; hit.dataset.i = String(index); hit.textContent = line;
        hit.setAttribute('role', 'button'); hit.tabIndex = 0; hit.title = PEEK_TITLES[target.type];
        nodes.push(hit);
      } else nodes.push(document.createTextNode(line));
      if (index < lines.length - 1) nodes.push(document.createTextNode('\n'));
    });
    body.replaceChildren(...nodes);
    const open = (event) => {
      const hit = event.target.closest?.('.tool-hit');
      if (!hit) return;
      event.preventDefault();
      peek(targets[Number(hit.dataset.i)], hit);
    };
    body.addEventListener('click', open);
    body.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') open(event); });
  }
  // ---------- Tool output views ----------
  // A card's raw output becomes a view that suits the tool (shapes are read by media/tool-format.js): a file read is code
  // with a line-number gutter and the editor's colours; Grep matches group by file; Glob is a file list; WebSearch is a
  // link list; shell output keeps its terminal colours under the command; edits are coloured diffs. Wide lines scroll
  // sideways instead of wrapping (a wrap button flips that), and the expand button opens the same view large.
  // Views are built when a card first opens, so hundreds of closed steps cost nothing.
  const toolRawOutput = new WeakMap(); // card -> its output text, kept once a view has replaced the body's own text
  const toolInfo = new WeakMap(); // card -> { name, kind, command, diffLines }
  const TV_ROWS = 1200; // rows drawn at once; the rest is one click away
  const TV_ICONS = {
    wrap: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 4h11M2.5 8h8.25a2.25 2.25 0 0 1 0 4.5H8.5"/><path d="m10 11 -1.75 1.5L10 14M2.5 12h2.5"/></svg>',
    expand: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5 9 7M2.5 13.5 7 9"/></svg>',
    file: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 1.75h5l3.5 3.5v8a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-10.5a1 1 0 0 1 1-1z"/><path d="M9 1.75v3.5h3.5"/></svg>',
    image: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="2.5" width="11" height="11" rx="2"/><circle cx="5.75" cy="5.75" r="1.1"/><path d="m13.5 11-3.5-3.5-5.5 5.5"/></svg>',
    link: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="5.5"/><ellipse cx="8" cy="8" rx="2.4" ry="5.5"/><path d="M2.5 8h11"/></svg>',
  };
  const rawToolOutput = (card) => toolRawOutput.get(card) ?? card.querySelector('.tool-body')?.textContent ?? '';
  const tvEl = (tag, cls, text) => { const el = document.createElement(tag); if (cls) el.className = cls; if (text !== undefined) el.textContent = text; return el; };

  function tvButton(title, icon, onClick) {
    const button = tvEl('button', 'tv-btn');
    button.type = 'button'; button.title = title; button.setAttribute('aria-label', title); button.innerHTML = icon;
    button.addEventListener('click', (event) => { event.preventDefault(); event.stopPropagation(); onClick(button); });
    return button;
  }

  // Code-like rows: [{ n | label, text | segments, kind, gap }] -> a sideways-scrolling block with a sticky gutter.
  // `lang` colours the text through Shiki; rows keep their own kind tint (diff add/del, grep context, log tone).
  function tvRows(rows, { lang = '', gutter = true, scroll = true } = {}) {
    const holder = tvEl('div', `tv-scroll${gutter ? '' : ' no-gutter'}${scroll ? '' : ' is-flat'}`);
    const list = tvEl('div', 'tv-rows');
    holder.append(list);
    const widest = rows.reduce((max, row) => Math.max(max, String(row.n ?? row.label ?? '').length), 0);
    list.style.setProperty('--tv-nw', `${Math.max(widest, 2)}ch`);
    const cells = []; // { el, index }: where each real line's colours go
    let codeIndex = 0;
    for (const row of rows) if (!row.gap) row.index = codeIndex++;
    const draw = (batch) => {
      const frag = document.createDocumentFragment();
      for (const row of batch) {
        const line = tvEl('div', `tv-row${row.gap ? ' is-gap' : ''}${row.kind ? ` is-${row.kind}` : ''}`);
        if (row.target) { line.dataset.line = String(row.n); line.classList.add('is-link'); }
        if (gutter) line.append(tvEl('span', 'tv-n', row.gap ? '⋮' : String(row.label ?? row.n ?? '')));
        const cell = tvEl('span', 'tv-c');
        if (row.segments) for (const seg of row.segments) { if (seg.cls) cell.append(Object.assign(tvEl('span', seg.cls), { textContent: seg.text })); else cell.append(seg.text); }
        else cell.textContent = row.gap ? '' : (row.text || '');
        line.append(cell);
        if (!row.gap) cells.push({ el: cell, index: row.index, text: row.text });
        frag.append(line);
      }
      return frag;
    };
    list.append(draw(rows.slice(0, TV_ROWS)));
    const paint = () => {
      if (!lang) return;
      const html = highlightHtml(rows.filter((row) => !row.gap).map((row) => row.text).join('\n'), lang, true);
      if (!html) return;
      const parts = html.split('\n');
      for (const cell of cells) if (parts[cell.index] !== undefined && cell.el.textContent === cell.text) cell.el.innerHTML = parts[cell.index];
    };
    if (rows.length > TV_ROWS) {
      const more = tvEl('button', 'tv-more', `Show ${rows.length - TV_ROWS} more lines`);
      more.type = 'button';
      more.addEventListener('click', () => { more.remove(); list.append(draw(rows.slice(TV_ROWS))); paint(); });
      list.after(more);
    }
    return { el: holder, paint };
  }

  // The frame every view sits in: a slim bar (what it is, how big; wrap / copy / expand) over the content.
  function tvFrame({ lead = [], left = [], content, painters = [], copy = '', wrap = false, expand = null, className = '' }) {
    const frame = tvEl('div', `tv${wrap ? ' is-wrap' : ''}${className ? ` ${className}` : ''}`);
    const bar = tvEl('div', 'tv-bar');
    const info = tvEl('div', 'tv-bar-left');
    for (const part of left) info.append(part);
    const actions = tvEl('div', 'tv-actions');
    const wrapButton = tvButton('Wrap long lines', TV_ICONS.wrap, (button) => { frame.classList.toggle('is-wrap'); button.classList.toggle('is-on', frame.classList.contains('is-wrap')); });
    wrapButton.classList.toggle('is-on', wrap);
    actions.append(wrapButton);
    if (copy) actions.append(tvButton('Copy', COPY_ICON, (button) => {
      void navigator.clipboard?.writeText(copy).then(() => {
        button.innerHTML = CHECK_ICON; button.title = 'Copied';
        setTimeout(() => { button.innerHTML = COPY_ICON; button.title = 'Copy'; }, 1400);
      }).catch(() => {});
    }));
    if (expand) actions.append(tvButton('View larger', TV_ICONS.expand, expand));
    bar.append(info, actions);
    frame.append(...lead, bar, ...(Array.isArray(content) ? content : [content]));
    if (painters.length) {
      frame.paint = () => painters.forEach((paint) => paint());
      toolViews.add(frame);
      if (highlighter && editorThemeName) frame.paint();
      else void ensureHighlighter().then(() => { if (frame.isConnected) frame.paint(); });
    }
    return frame;
  }
  const tvChip = (text, cls = '') => tvEl('span', `tv-chip${cls ? ` ${cls}` : ''}`, text);
  const tvLabel = (text) => tvEl('span', 'tv-label', text);
  const plural = (n, one, many = `${one}s`) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
  const langLabel = (lang) => ({ javascript: 'JS', typescript: 'TS', powershell: 'PowerShell', bash: 'Shell', markdown: 'MD', bat: 'Batch' }[lang] || lang.toUpperCase());

  function tvNote(lines) {
    const note = tvEl('div', 'tv-note', lines.join('\n').trim());
    return note.textContent ? note : null;
  }

  function viewRead(info, parsed, big, expand) {
    const lang = window.toolFormat.langFor(info.command);
    const rows = tvRows(parsed.rows, { lang });
    const first = parsed.rows[0].n, last = parsed.rows[parsed.rows.length - 1].n;
    const range = first === 1 ? plural(parsed.rows.length, 'line') : `lines ${first}–${last}`;
    const notes = tvNote([...parsed.head, ...parsed.tail]);
    return tvFrame({ left: [...(lang ? [tvChip(langLabel(lang))] : []), tvLabel(range)], content: [rows.el, ...(notes ? [notes] : [])], painters: [rows.paint], copy: parsed.rows.map((row) => row.text).join('\n'), expand: big ? null : expand });
  }

  function viewDiff(info, big, expand) {
    const lang = window.toolFormat.langFor(info.command);
    const sign = { '+': '+', '-': '−' };
    const rows = tvRows(info.diffLines.map((line) => ({ label: sign[line[0]] || '', text: line.slice(1), kind: line[0] === '+' ? 'add' : line[0] === '-' ? 'del' : '' })), { lang });
    const add = info.diffLines.filter((line) => line[0] === '+').length, del = info.diffLines.filter((line) => line[0] === '-').length;
    const stat = tvEl('span', 'tv-label');
    stat.append(Object.assign(tvEl('span', 'diff-add'), { textContent: `+${add}` }), ' ', Object.assign(tvEl('span', 'diff-del'), { textContent: `−${del}` }));
    return tvFrame({ left: [...(lang ? [tvChip(langLabel(lang))] : []), stat], content: rows.el, painters: [rows.paint], copy: info.diffLines.join('\n'), wrap: info.previewOnly, expand: big ? null : expand });
  }

  // path:line:text matches, grouped under their file; a file header or a line number opens the editor there.
  function viewGrep(info, grep, big, expand) {
    const groups = tvEl('div', 'tv-groups');
    const painters = [];
    for (const group of grep.groups) {
      const { name, dir } = window.toolFormat.splitPath(group.file);
      const head = tvEl('button', 'tv-file');
      head.type = 'button'; head.dataset.path = group.file; head.title = `Open ${group.file}`;
      head.append(tvEl('span', 'tv-file-icon'), tvEl('span', 'tv-file-name', name), tvEl('span', 'tv-file-dir', dir), tvEl('span', 'tv-file-count', String(group.rows.filter((row) => !row.gap && !row.context).length)));
      head.firstChild.innerHTML = TV_ICONS.file;
      const lang = window.toolFormat.langFor(group.file);
      const rows = tvRows(group.rows.map((row) => row.gap ? { gap: true } : { n: row.n, text: row.text, kind: row.context ? 'ctx' : '', target: true }), { lang, scroll: false });
      rows.el.dataset.path = group.file;
      painters.push(rows.paint);
      groups.append(head, rows.el);
    }
    const open = (event) => {
      const row = event.target.closest?.('.tv-row[data-line]');
      const file = event.target.closest?.('.tv-file');
      if (row) peek({ type: 'file', value: row.closest('[data-path]').dataset.path, line: Number(row.dataset.line) });
      else if (file) peek({ type: 'file', value: file.dataset.path });
    };
    groups.addEventListener('click', open);
    const left = [tvLabel(`${plural(grep.hits, 'match', 'matches')} in ${plural(grep.files, 'file')}`)];
    const notes = tvNote(grep.loose);
    const copy = grep.groups.flatMap((group) => group.rows.filter((row) => !row.gap).map((row) => `${group.file}:${row.n}:${row.text}`)).join('\n');
    return tvFrame({ left, content: [groups, ...(notes ? [notes] : [])], painters, copy, expand: big ? null : expand });
  }

  function viewList(list, big, expand) {
    const box = tvEl('div', 'tv-list');
    const shown = list.items.slice(0, TV_ROWS);
    const draw = (items) => {
      for (const item of items) {
        const { name, dir } = window.toolFormat.splitPath(item.line);
        const row = tvEl('button', 'tv-item');
        row.type = 'button'; row.title = item.line;
        if (item.target?.value && (item.target.type === 'file' || item.target.type === 'image')) row.dataset.path = item.target.value;
        row.append(Object.assign(tvEl('span', 'tv-file-icon'), { innerHTML: TV_ICONS[item.target.type] || TV_ICONS.file }), tvEl('span', 'tv-file-name', name), tvEl('span', 'tv-file-dir', dir));
        row.addEventListener('click', () => peek(item.target, row));
        box.append(row);
      }
    };
    draw(shown);
    if (list.items.length > TV_ROWS) {
      const more = tvEl('button', 'tv-more', `Show ${list.items.length - TV_ROWS} more files`);
      more.type = 'button';
      more.addEventListener('click', () => { more.remove(); draw(list.items.slice(TV_ROWS)); });
      box.append(more);
    }
    const notes = tvNote(list.tail);
    const holder = tvEl('div', 'tv-scroll is-flat');
    holder.append(box);
    return tvFrame({ left: [tvLabel(plural(list.items.length, 'file'))], content: [holder, ...(notes ? [notes] : [])], copy: list.items.map((item) => item.line).join('\n'), expand: big ? null : expand });
  }

  function viewSearch(info, search) {
    const links = tvEl('div', 'tv-list');
    for (const link of search.links) {
      const row = tvEl('button', 'tv-item tv-link');
      row.type = 'button'; row.title = link.url;
      row.append(Object.assign(tvEl('span', 'tv-file-icon'), { innerHTML: TV_ICONS.link }), tvEl('span', 'tv-file-name', link.title), tvEl('span', 'tv-file-dir', window.toolFormat.hostOf(link.url)));
      row.addEventListener('click', () => peek({ type: 'url', value: link.url }));
      links.append(row);
    }
    const content = [links];
    if (search.summary) { const summary = tvEl('div', 'tv-md msg-body'); summary.append(buildMessageBody(search.summary)); content.push(summary); }
    return tvFrame({ left: [tvLabel(search.query ? `“${search.query}”` : 'Search'), tvLabel(plural(search.links.length, 'result'))], content, copy: `${search.links.map((link) => `${link.title}\n${link.url}`).join('\n')}\n\n${search.summary}`.trim(), wrap: true });
  }

  function viewMarkdown(text) {
    const md = tvEl('div', 'tv-md msg-body');
    md.append(buildMessageBody(text.trim()));
    return tvFrame({ left: [tvLabel('Result')], content: md, copy: text.trim(), wrap: true });
  }

  // The command as typed (highlighted, wrapped, under a prompt), then its output with terminal colours kept. An open card
  // hides its header's copy of the command, so the bar sits between them and only describes the output.
  function viewShell(info, text, running, failed, big, expand) {
    const format = window.toolFormat;
    const { script, lang } = format.unwrapCommand(info.name, info.command);
    const scriptLines = String(script).replace(/\r\n/g, '\n').split('\n');
    const command = tvRows(scriptLines.map((line, index) => ({ label: index ? '' : (lang === 'powershell' ? 'PS' : '$'), text: line })), { lang });
    command.el.classList.add('tv-cmd');
    const painters = [command.paint];
    const content = [command.el];
    let outputRows = null, outputLang = '';
    if (text.trim()) {
      const body = format.hasAnsi(text) ? format.parseAnsi(text) : null;
      let lines = body ? null : text.replace(/\n+$/, '').split('\n');
      if (body) { while (body.length > 1 && !body[body.length - 1].length) body.pop(); }
      if (body) outputRows = body.map((segments) => { const line = segments.map((seg) => seg.text).join(''); return { segments, text: line, kind: segments.some((seg) => seg.cls) ? '' : format.lineTone(line) }; }); // coloured lines keep their own colours
      else if (format.looksLikeJson(text)) {
        outputLang = 'json';
        let pretty = text.trim();
        if (!pretty.includes('\n')) { try { pretty = JSON.stringify(JSON.parse(pretty), null, 2); } catch { /* keep it as it came */ } }
        lines = pretty.split('\n');
        outputRows = lines.map((line) => ({ text: line }));
      } else if (format.looksLikeDiff(text)) outputRows = lines.map((line) => ({ text: line, kind: format.diffTone(line) }));
      else outputRows = lines.map((line) => ({ text: line, kind: format.lineTone(line) }));
      const out = tvRows(outputRows, { lang: outputLang, gutter: false });
      out.el.classList.add('tv-out');
      content.push(out.el); painters.push(out.paint);
    }
    const count = outputRows ? outputRows.length : 0;
    const status = count ? tvLabel(plural(count, 'line')) : tvEl('span', `tv-label${running ? ' is-running' : ''}`, running ? 'Running…' : 'No output');
    const left = [...(failed ? [tvChip('Failed', 'is-error')] : []), tvEl('span', 'tv-label tv-title', 'Output'), status];
    const copy = text.trim() ? (outputRows || []).map((row) => row.text).join('\n') : script;
    return tvFrame({ lead: [command.el], left, content: content.slice(1), painters, copy, expand: big ? null : expand, className: 'tv-shell' });
  }

  function viewJson(text, big, expand) {
    let pretty = text.trim();
    try { pretty = JSON.stringify(JSON.parse(pretty), null, 2); } catch { /* shown as it came */ }
    const rows = tvRows(pretty.split('\n').map((line, index) => ({ n: index + 1, text: line })), { lang: 'json' });
    return tvFrame({ left: [tvChip('JSON')], content: rows.el, painters: [rows.paint], copy: pretty, expand: big ? null : expand });
  }

  function viewStatusList(parsed, big, expand) {
    const list = tvEl('div', 'tv-status-list');
    for (const item of parsed.items) {
      const row = tvEl('div', 'tv-status-row');
      row.append(tvEl('span', `tv-status-dot is-${item.tone}`));
      const main = tvEl('div', 'tv-status-main');
      main.append(tvEl('span', 'tv-status-title', item.title));
      if (item.detail) main.append(tvEl('span', 'tv-status-detail', item.detail));
      row.append(main);
      if (item.type) row.append(tvEl('span', 'tv-status-meta', item.type));
      row.append(tvEl('span', `tv-status-pill is-${item.tone}`, item.status));
      list.append(row);
    }
    const copy = parsed.items.map((item) => [item.title, item.type, item.status, item.detail].filter(Boolean).join(' · ')).join('\n');
    return tvFrame({ left: [tvLabel(plural(parsed.items.length, 'item'))], content: list, copy, wrap: true, expand: big ? null : expand });
  }

  function viewChecklist(text) {
    const lines = String(text || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    if (!lines.length) return null;
    const list = document.createElement('ul');
    list.className = 'todo-steps';
    lines.forEach((raw) => {
      let state = 'pending';
      let title = raw;
      if (/^(?:✓|✔|☑|\[x\]|-\s*\[x\])\s*/i.test(raw)) {
        state = 'done';
        title = raw.replace(/^(?:✓|✔|☑|\[x\]|-\s*\[x\])\s*/i, '');
      } else if (/^(?:▸|▶|►|→|•|\[-\]|-\s*\[-\])\s*/.test(raw)) {
        state = 'active';
        title = raw.replace(/^(?:▸|▶|►|→|•|\[-\]|-\s*\[-\])\s*/, '');
      } else if (/^(?:○|◯|☐|\[ \]|-\s*\[ \])\s*/.test(raw)) {
        state = 'pending';
        title = raw.replace(/^(?:○|◯|☐|\[ \]|-\s*\[ \])\s*/, '');
      }
      const item = document.createElement('li');
      item.className = `todo-step is-${state}`;
      const dot = document.createElement('span');
      dot.className = 'todo-step-dot';
      dot.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span');
      label.className = 'todo-step-text';
      label.textContent = title || raw;
      item.append(dot, label);
      list.append(item);
    });
    return list;
  }

  // The view for one card, or null to leave its plain text. `big` is the expanded copy in the viewer.
  function buildToolView(card, big = false) {
    const info = toolInfo.get(card);
    if (!info || !window.toolFormat) return null;
    const expand = info.previewOnly ? null : () => openToolViewer(card);
    if (info.diffLines) return viewDiff(info, big, expand);
    const text = window.toolFormat.normalize(rawToolOutput(card));
    const running = card.classList.contains('is-running'), failed = card.classList.contains('is-error');
    if (info.kind === 'shell') return viewShell(info, text, running, failed, big, expand);
    if (!text.trim() && !failed && info.name === 'web_search' && info.command) {
      const queries = info.command.split('\n').map(query => ({ text: query }));
      return tvFrame({ left: [tvLabel(queries.length === 1 ? 'Query' : 'Queries')], content: [tvRows(queries, { gutter: false }).el], copy: info.command, wrap: true });
    }
    if (!text.trim()) return null;
    if (!failed && info.kind === 'todo') return viewChecklist(text);
    const format = window.toolFormat;
    const display = toolDisplayName(info.name, info.kind);
    if (info.kind === 'read') { const parsed = format.parseNumbered(text); if (parsed) return viewRead(info, parsed, big, expand); }
    if (display === 'Grep') { const grep = format.parseGrep(text); if (grep) return viewGrep(info, grep, big, expand); }
    if (display === 'Grep' || display === 'Glob' || info.kind === 'read') { const list = format.parseFileList(text); if (list) return viewList(list, big, expand); }
    if (!failed && info.kind === 'plan') return viewMarkdown(text);
    if (!failed && info.kind === 'web') { const search = format.parseSearch(text); return search ? viewSearch(info, search) : viewMarkdown(text); }
    if (!failed && (info.kind === 'agent' || info.kind === 'task' || info.kind === 'other')) {
      const statusList = format.parseStatusList(text);
      if (statusList) return viewStatusList(statusList, big, expand);
      if (info.kind === 'agent') return viewMarkdown(text);
    }
    if (!failed && format.looksLikeJson(text)) return viewJson(text, big, expand);
    return null;
  }

  const lazyToolOutputs = new WeakMap(); // card -> { index, toolId, length, requested }
  const lazyById = new Map(); // `${chatId}:${index}` -> card, while the host is answering
  // True while the card's full output is still on its way (the preview stays in view until it lands).
  function requestFullOutput(card) {
    const lazy = lazyToolOutputs.get(card);
    if (!lazy) return false;
    if (!lazy.requested) {
      lazy.requested = true;
      lazyById.set(`${currentChatId}:${lazy.index}`, card);
      card.classList.add('is-loading-output');
      vscode.postMessage({ type: 'requestToolOutput', chatId: currentChatId, index: lazy.index, toolId: lazy.toolId });
    }
    return true;
  }
  function receiveToolOutput(message) {
    const card = lazyById.get(`${message.chatId}:${message.index}`);
    lazyById.delete(`${message.chatId}:${message.index}`);
    if (!card) return;
    card.classList.remove('is-loading-output');
    const lazy = lazyToolOutputs.get(card);
    if (typeof message.text !== 'string' && typeof message.diff !== 'string') { if (lazy) lazy.requested = false; return; } // opening it again asks again
    lazyToolOutputs.delete(card); card.classList.remove('is-lazy');
    if (typeof message.diff === 'string') {
      const info = toolInfo.get(card);
      if (info && info.kind === 'edit') {
        info.diffLines = message.diff.split('\n');
        card.dataset.diff = '1';
      }
    }
    resetToolView(card, typeof message.text === 'string' ? message.text : ''); // draws the view when the card is open
  }
  function ensureToolView(card) {
    if (card.dataset.view === '1') return;
    const info = toolInfo.get(card), body = card.querySelector('.tool-body');
    if (!info || !body) return;
    if (card.classList.contains('is-running') && info.kind !== 'shell' && !rawToolOutput(card)) return; // nothing to show yet
    const raw = rawToolOutput(card);
    const view = buildToolView(card);
    card.dataset.view = '1';
    if (!view) return;
    toolRawOutput.set(card, raw);
    body.classList.add('has-view');
    body.replaceChildren(view);
  }
  // A card whose output changed (a finished step, a rerun) forgets its view and draws again if it is open.
  function resetToolView(card, text) {
    const body = card.querySelector('.tool-body');
    delete card.dataset.view;
    toolRawOutput.delete(card);
    if (!body) return;
    body.classList.remove('has-view');
    body.textContent = text;
    if (card.open) ensureToolView(card);
    if (card === hoverCard) refreshToolHover();
  }

  // ---------- Hover card ----------
  // Rest the pointer on a closed step and the view you would get by opening it floats beside the row: the same views,
  // pictures and players, so a run of steps can be read one after another without a click. Once one card has been shown,
  // moving to the next row shows it after a short beat instead of the full wait.
  const HOVER_WAIT = 1000, HOVER_WARM_WAIT = 180, HOVER_WARM_MS = 1200, HOVER_LEAVE_MS = 160;
  const toolHover = document.createElement('div');
  toolHover.id = 'tool-hover-card';
  toolHover.className = 'tool-hover';
  toolHover.setAttribute('role', 'group');
  toolHover.hidden = true;
  const toolHoverHead = document.createElement('div');
  toolHoverHead.className = 'th-head';
  const toolHoverScroll = document.createElement('div');
  toolHoverScroll.className = 'th-scroll';
  const toolHoverBody = document.createElement('div');
  toolHoverBody.className = 'th-body';
  toolHoverScroll.append(toolHoverBody);
  toolHover.append(toolHoverHead, toolHoverScroll);
  document.body.append(toolHover);
  let hoverCard = null, hoverAnchor = null, hoverTimer = 0, hoverLeaveTimer = 0, hoverClosedAt = -Infinity, hoverFrame = 0;
  const hoverSizer = new ResizeObserver(() => { if (hoverCard) placeToolHover(); });
  hoverSizer.observe(toolHoverBody);

  function closeToolHover() {
    clearTimeout(hoverTimer); clearTimeout(hoverLeaveTimer);
    cancelAnimationFrame(hoverFrame); hoverFrame = 0;
    hoverCard = hoverAnchor = null;
    if (toolHover.hidden) return;
    hoverClosedAt = performance.now();
    toolHover.hidden = true;
    for (const frame of toolHoverBody.querySelectorAll('.tv')) toolViews.delete(frame);
    toolHoverBody.replaceChildren(); toolHoverHead.replaceChildren();
  }

  // The header: what ran, how it ended, how long it took. The subject (path, query, intent) repeats the row's own label.
  function buildToolHoverHead(card, info) {
    const frag = document.createDocumentFragment();
    const top = tvEl('div', 'th-top');
    top.append(Object.assign(tvEl('span', 'th-icon'), { innerHTML: TOOL_ICONS[info.kind] || TOOL_ICONS.other }), tvEl('span', 'th-name', toolDisplayName(info.name, info.kind)));
    const running = card.classList.contains('is-running');
    const status = card.classList.contains('is-error') ? tvChip('Failed', 'is-error') : card.classList.contains('is-cancelled') ? tvChip('Interrupted') : running ? tvChip('Running…', 'is-running') : null;
    const note = card.querySelector('.tool-meta')?.textContent || '';
    const time = card.querySelector('.tool-time')?.textContent || '';
    top.append(tvEl('span', 'th-spacer'), ...(status ? [status] : []), ...[note, time].filter(Boolean).map((text) => tvEl('span', 'th-meta', text)));
    frag.append(top);
    const label = card.querySelector('.tool-label');
    if (label?.textContent && info.kind !== 'todo' && (info.kind !== 'shell' || card.classList.contains('has-summary'))) {
      const sub = label.cloneNode(true);
      sub.className = `th-sub${label.classList.contains('is-path') ? ' is-path' : ''}`;
      frag.append(sub);
    }
    return frag;
  }

  // Everything an opened card would show, or null when there is nothing yet. Asks for a long output the way opening does.
  function buildToolHoverBody(card, info) {
    const parts = [];
    const raw = rawToolOutput(card) || '';
    const failed = card.classList.contains('is-error');
    const app = !failed ? extractMcpApp(raw) : null;
    const pictures = [...card.querySelectorAll('.tool-thumbs .tool-thumb img')];
    if (pictures.length) {
      const row = tvEl('div', 'th-pictures');
      for (const source of pictures) {
        const thumb = tvEl('button', 'tool-thumb');
        thumb.type = 'button'; thumb.title = 'Preview picture';
        const img = Object.assign(document.createElement('img'), { src: source.src, alt: source.alt, draggable: false });
        thumb.append(img);
        row.append(thumb);
      }
      parts.push(row);
    }
    const target = info.previewOnly ? null : window.toolTargets?.cardTarget(info.kind, info.command);
    const media = target ? buildToolMedia(target) : null;
    if (media) parts.push(media);
    if (app) parts.push(buildMcpAppEl(app));
    const lazy = requestFullOutput(card);
    if (!app && !(media && !raw.trim())) {
      let view = null;
      try { view = buildToolView(card); } catch { /* fall back to the text */ }
      const text = window.toolFormat?.stripAnsi?.(raw) ?? raw;
      if (view) { view.classList?.add('is-wrap'); parts.push(view); }
      else if (text.trim()) parts.push(tvEl('pre', `th-text${failed ? ' is-error' : ''}`, text.length > 20000 ? `${text.slice(0, 20000)}\n…` : text.trim()));
    }
    if (lazy) parts.push(tvEl('div', 'th-note', 'Loading the full output…'));
    else if (card.classList.contains('is-running') && !parts.length) parts.push(tvEl('div', 'th-note is-running', 'Running…'));
    return parts.length ? parts : null;
  }

  function drawToolHover() {
    const info = hoverCard && toolInfo.get(hoverCard);
    const parts = info && buildToolHoverBody(hoverCard, info);
    if (!parts) return false;
    for (const frame of toolHoverBody.querySelectorAll('.tv')) toolViews.delete(frame);
    const top = toolHoverScroll.scrollTop;
    toolHoverHead.replaceChildren(buildToolHoverHead(hoverCard, info));
    // Views and text sit on a recessed panel like an opened card's body; media and notes bring their own.
    toolHoverBody.replaceChildren(...parts.map((part) => {
      if (!part.matches?.('.tv, .todo-steps, .th-text')) return part;
      const panel = tvEl('div', 'th-panel');
      panel.append(part);
      return panel;
    }));
    toolHover.hidden = false;
    toolHoverScroll.scrollTop = top;
    return true;
  }

  function placeToolHover() {
    if (!hoverAnchor?.isConnected) { closeToolHover(); return; }
    const rect = hoverAnchor.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > innerHeight) { closeToolHover(); return; }
    const gap = 6, edge = 8;
    const width = Math.min(720, innerWidth - edge * 2);
    toolHover.style.width = `${width}px`;
    toolHover.style.left = `${Math.max(edge, Math.min(rect.left + 24, innerWidth - width - edge))}px`;
    toolHover.style.maxHeight = '';
    const room = { below: innerHeight - rect.bottom - gap - edge, above: rect.top - gap - edge };
    const height = toolHover.offsetHeight;
    let top;
    if (height <= room.below) top = rect.bottom + gap;
    else if (height <= room.above) top = rect.top - gap - height;
    else if (room.below >= room.above) { toolHover.style.maxHeight = `${room.below}px`; top = rect.bottom + gap; }
    else { toolHover.style.maxHeight = `${room.above}px`; top = rect.top - gap - toolHover.offsetHeight; }
    toolHover.style.top = `${Math.max(edge, top)}px`;
    toolHover.classList.toggle('is-above', top < rect.top);
  }

  function showToolHover(card, anchor) {
    if (!card.isConnected || !anchor.isConnected || card.open) return;
    const wasShown = !toolHover.hidden;
    hoverCard = card; hoverAnchor = anchor;
    if (!drawToolHover()) { closeToolHover(); return; }
    placeToolHover();
    toolHover.classList.toggle('is-switching', wasShown);
    if (!wasShown) { toolHover.classList.remove('is-in'); void toolHover.offsetWidth; toolHover.classList.add('is-in'); }
  }
  // Output arriving for the card on show (a long result, a finished run) redraws it once per frame.
  function refreshToolHover() {
    if (hoverFrame) return;
    hoverFrame = requestAnimationFrame(() => {
      hoverFrame = 0;
      if (!hoverCard) return;
      if (!drawToolHover()) closeToolHover(); else placeToolHover();
    });
  }

  // The card never takes the pointer: rows under it stay hoverable, so moving down a list reads one step after another.
  // Clicking still opens the step under the pointer; the wheel scrolls the card while the pointer is over it.
  document.addEventListener('pointerover', (event) => {
    if (event.pointerType === 'touch' || event.buttons) return;
    const summary = event.target instanceof Element ? event.target.closest('.tool-card > summary') : null;
    if (!summary) return;
    const card = summary.parentElement;
    if (card.open || card.closest('.image-lightbox')) return;
    clearTimeout(hoverLeaveTimer);
    if (card === hoverCard) return;
    // The native tooltip would sit on top of this card.
    card.removeAttribute('title'); summary.querySelector('.tool-label')?.removeAttribute('title');
    clearTimeout(hoverTimer);
    const warm = !toolHover.hidden || performance.now() - hoverClosedAt < HOVER_WARM_MS;
    hoverTimer = setTimeout(() => showToolHover(card, summary), warm ? HOVER_WARM_WAIT : HOVER_WAIT);
  });
  document.addEventListener('pointerout', (event) => {
    const summary = event.target instanceof Element ? event.target.closest('.tool-card > summary') : null;
    if (!summary || summary.contains(event.relatedTarget)) return;
    clearTimeout(hoverTimer);
    if (hoverAnchor === summary) hoverLeaveTimer = setTimeout(closeToolHover, HOVER_LEAVE_MS);
  });
  document.addEventListener('pointerdown', closeToolHover, true);
  document.addEventListener('toggle', (event) => { if (event.target === hoverCard) closeToolHover(); }, true);
  document.addEventListener('wheel', (event) => {
    if (toolHover.hidden) return;
    const box = toolHover.getBoundingClientRect();
    const over = event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom;
    if (over && toolHoverScroll.scrollHeight > toolHoverScroll.clientHeight) { toolHoverScroll.scrollTop += event.deltaY; event.preventDefault(); }
    else closeToolHover();
  }, { passive: false, capture: true });
  document.addEventListener('scroll', () => { if (hoverCard) placeToolHover(); }, true);
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !toolHover.hidden) closeToolHover(); }, true);
  window.addEventListener('resize', closeToolHover);
  window.addEventListener('blur', closeToolHover);

  const pendingToolQuotes = new Map();
  let toolQuoteSeq = 0;

  function parseImmediateDiffLines(diffText, outputText) {
    const ranges = [];
    const re = /^@@\s+-\d+(?:,\d+)?\s+\+(\d+)(?:,(\d+))?\s+@@/gm;
    let m;
    while ((m = re.exec(String(diffText || '')))) {
      const start = Number(m[1]);
      const count = m[2] !== undefined ? Number(m[2]) : 1;
      if (Number.isFinite(start) && start > 0) ranges.push(count > 1 ? `${start}–${start + count - 1}` : `${start}`);
    }
    if (ranges.length) return ranges.slice(0, 4).join(', ');
    const om = String(outputText || '').match(/starting at line (\d+)/i) || String(outputText || '').match(/\blines?\s+(\d+)\s*[-–]\s*(\d+)/i);
    if (!om) return '';
    const start = Number(om[1]);
    if (!Number.isFinite(start) || start <= 0) return '';
    if (om[2] && Number(om[2]) >= start) return `${start}–${om[2]}`;
    const added = String(diffText || '').split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).length;
    return added > 1 ? `${start}–${start + added - 1}` : `${start}`;
  }

  function compactQuoteBlock(text, { maxLines = 36, maxChars = 2400 } = {}) {
    const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    if (!lines.length) return '';
    const kept = [];
    let chars = 0;
    for (let i = 0; i < lines.length; i++) {
      if (kept.length >= maxLines || chars + lines[i].length + 1 > maxChars) {
        const rest = lines.length - i;
        if (rest > 0) kept.push(`… (+${rest} more ${rest === 1 ? 'line' : 'lines'})`);
        break;
      }
      kept.push(lines[i]);
      chars += lines[i].length + 1;
    }
    return kept.join('\n');
  }

  function buildToolQuoteContent({ display, kind, filePath, lineRange, diffText, rawOut, selection, command }) {
    const refPath = filePath || command || '';
    const loc = refPath ? `${refPath}${lineRange ? `:${lineRange}` : ''}` : '';
    const source = loc ? `${display} · ${loc}` : display;
    const lang = refPath ? (window.toolFormat?.langFor?.(refPath) || '') : '';
    if (selection) {
      const text = lang ? `\`\`\`${lang}\n${selection}\n\`\`\`` : selection;
      return { source, text };
    }
    if (kind === 'edit') {
      const compact = compactQuoteBlock(diffText || rawOut);
      if (compact) {
        const text = diffText ? `\`\`\`diff\n${compact}\n\`\`\`` : compact;
        return { source, text };
      }
      return { source, text: loc ? `Edited ${loc}` : display };
    }
    if (kind === 'read') {
      const parsed = window.toolFormat?.parseNumbered?.(rawOut);
      const code = parsed ? parsed.rows.map((r) => `${r.n}: ${r.text}`).join('\n') : rawOut;
      const compact = compactQuoteBlock(code);
      if (compact) return { source, text: `\`\`\`${lang}\n${compact}\n\`\`\`` };
      return { source, text: loc ? `Viewed ${loc}` : display };
    }
    if (kind === 'shell') {
      const cmdLine = command ? `$ ${command.trim()}` : '';
      const outPart = compactQuoteBlock(window.toolFormat?.stripAnsi?.(rawOut) || rawOut, { maxLines: 24, maxChars: 1600 });
      const body = [cmdLine, outPart].filter(Boolean).join('\n');
      return { source: display, text: body || display };
    }
    const outPart = compactQuoteBlock(rawOut, { maxLines: 28, maxChars: 1800 });
    return { source, text: outPart || loc || display };
  }

  function answerToolCard({ card, selection = '', rowLine = null, rowPath = '' } = {}) {
    if (!card) return;
    const info = toolInfo.get(card) || { name: '', kind: 'other', command: card.dataset.path || '', diffLines: null };
    const display = toolDisplayName(info.name, info.kind);
    const rawOut = rawToolOutput(card) || '';
    const diffText = Array.isArray(info.diffLines) ? info.diffLines.join('\n') : '';
    const targetPath = rowPath || ((info.kind === 'edit' || info.kind === 'read') ? (card.dataset.path || info.command || '') : '');
    let lineRange = rowLine ? String(rowLine) : '';
    if (!lineRange && info.kind === 'edit') lineRange = parseImmediateDiffLines(diffText, rawOut);
    if (!lineRange && info.kind === 'read') {
      const parsed = window.toolFormat?.parseNumbered?.(rawOut);
      if (parsed?.rows?.length) {
        const first = parsed.rows[0].n, last = parsed.rows[parsed.rows.length - 1].n;
        lineRange = last > first ? `${first}–${last}` : `${first}`;
      }
    }
    const quoteKind = info.kind === 'edit' ? 'edit'
      : info.kind === 'read' ? 'code'
      : info.kind === 'shell' ? 'terminal'
      : 'tool';
    const initial = buildToolQuoteContent({
      display, kind: info.kind, filePath: targetPath, lineRange, diffText, rawOut, selection, command: info.command || '',
    });
    const quoteId = addReplyQuote(initial.text, initial.source, { kind: quoteKind, path: targetPath });
    const lazy = lazyToolOutputs.get(card);
    const needsResolve = Boolean(quoteId && !selection && !rowLine && ((info.kind === 'edit' && targetPath && (!lineRange || !diffText)) || lazy));
    if (needsResolve) {
      const requestId = `tq-${++toolQuoteSeq}`;
      pendingToolQuotes.set(requestId, { quoteId, display, kind: info.kind, filePath: targetPath, command: info.command || '', diffText, rawOut });
      vscode.postMessage({
        type: 'resolveToolQuote',
        requestId,
        chatId: currentChatId,
        toolId: card.dataset.toolId || '',
        index: lazy?.index,
        file: targetPath,
        kind: info.kind,
        diff: diffText,
        output: rawOut,
      });
    }
  }

  function receiveToolQuoteResolved(message) {
    const pending = pendingToolQuotes.get(message.requestId);
    pendingToolQuotes.delete(message.requestId);
    if (!pending) return;
    const diffText = typeof message.diffSnippet === 'string' && message.diffSnippet ? message.diffSnippet : pending.diffText;
    const rawOut = typeof message.outputText === 'string' && message.outputText ? message.outputText : pending.rawOut;
    const filePath = message.file || pending.filePath;
    const lineRange = message.lineRange || '';
    const updated = buildToolQuoteContent({
      display: pending.display,
      kind: pending.kind,
      filePath,
      lineRange,
      diffText,
      rawOut,
      selection: '',
      command: pending.command,
    });
    updateReplyQuote(pending.quoteId, { source: updated.source, text: updated.text, path: filePath });
  }

  function openToolViewer(card) {
    const info = toolInfo.get(card);
    const view = buildToolView(card, true);
    if (!view || !info) return;
    view.classList.add('is-big');
    const isFile = (info.kind === 'read' || info.kind === 'edit') && window.toolTargets?.cardTarget(info.kind, info.command)?.type === 'file';
    const caption = isFile ? baseName(info.command) : card.querySelector('.tool-label')?.textContent?.slice(0, 120) || toolDisplayName(info.name, info.kind);
    openLightbox('', caption, false, isFile ? { name: caption, path: info.command } : { name: caption }, null, { viewer: { element: view, dispose() { toolViews.delete(view); } }, className: 'is-code', noDownload: true });
  }

  // The picture, sound or clip a step points at, drawn the same way in an opened card and in the hover card.
  function buildToolMedia(target) {
    if (target?.type === 'image') {
      const thumb = document.createElement('button');
      thumb.type = 'button'; thumb.className = 'tool-thumb is-loading'; thumb.title = 'Preview picture';
      void loadPreview(target.value).then((reply) => {
        thumb.classList.remove('is-loading');
        if (reply.error) { thumb.replaceWith(Object.assign(document.createElement('div'), { className: 'tool-thumb-note', textContent: reply.error })); return; }
        const img = document.createElement('img'); img.src = reply.uri; img.alt = reply.name || ''; img.draggable = false;
        thumb.append(img);
        thumb.addEventListener('click', () => peek(target, thumb));
      });
      return thumb;
    }
    if ((target?.type === 'audio' || target?.type === 'video') && window.inlineMedia) {
      const wrap = document.createElement('div');
      wrap.className = 'tool-media-wrap';
      const ext = target.value.split('.').pop()?.toLowerCase() || '';
      const card = window.inlineMedia.buildCard({ file: target.value, ext, label: baseName(target.value), kind: target.type });
      wrap.append(card);
      void loadPreview(target.value).then((reply) => {
        if (!wrap.isConnected) return;
        if (!window.inlineMedia.hydrateCard(card, reply, mediaHooks(card, reply))) {
          wrap.replaceWith(Object.assign(document.createElement('div'), { className: 'tool-thumb-note', textContent: reply?.error || 'Preview unavailable' }));
        }
      });
      return wrap;
    }
    return null;
  }

  // `host`: where the card goes (the agents viewer passes its own pane); default, the running turn.
  function appendToolCard({ name, command, intent = '', output, toolId, done, error, diff, cancelled, startedAt, durationMs, host = null, previewOnly = false }) {
    if (!host) clearEmptyState();
    // Older Codex page opens saved the URL only in the output.
    if (name === 'web_search' && !command && done) {
      const url = /^https?:\/\/[^\s]+(?=\nFind: |$)/i.exec(output?.text || '')?.[0];
      if (url) { name = 'web_fetch'; command = url; }
    }
    const skills = loadedSkillNames(name, command || '');
    const kind = skills.length ? 'skill' : toolKind(name);
    if (kind === 'stop') command = window.toolFormat?.stopTarget?.(output?.text, command) || command || '';
    // An edit's own "-"/"+" lines become its body and its +N -N count.
    const diffLines = kind === 'edit' && diff ? diff.split('\n') : null;
    if (diffLines) output = { ...output, added: diffLines.filter((l) => l[0] === '+').length, removed: diffLines.filter((l) => l[0] === '-').length };
    const details = document.createElement('details');
    toolInfo.set(details, { name, kind, command: command || '', diffLines, previewOnly });
    details.className = `tool-card tool-${kind}${done ? '' : ' is-running'}${error ? ' is-error' : ''}${cancelled ? ' is-cancelled' : ''}`;
    if (toolId) details.dataset.toolId = String(toolId);
    if (cancelled) details.title = 'Interrupted before a result was saved';
    const startMs = Number.isFinite(Number(startedAt)) && Number(startedAt) > 0 ? Number(startedAt) : Date.now();
    if (!done) details.dataset.startedAt = String(startMs);
    if (done && Number.isFinite(Number(durationMs))) details.dataset.durationMs = String(Math.round(Number(durationMs)));
    const wait = done || host ? null : waitSeconds(kind, command);
    if (wait !== null) {
      details.dataset.waitStart = String(startMs);
      if (wait) details.dataset.waitSecs = String(wait);
    }

    const summary = document.createElement('summary');
    const icon = document.createElement('span');
    icon.className = 'tool-icon';
    icon.innerHTML = TOOL_ICONS[kind] || TOOL_ICONS.other;
    const tool = document.createElement('span');
    tool.className = 'tool-name';
    tool.textContent = toolDisplayName(name, kind);
    const label = document.createElement('span');
    label.className = 'tool-label';
    label.title = command || '';
    // A file path reads like the Explorer: the name up front, its folder dimmed after it.
    const isPath = (kind === 'read' || kind === 'edit') && typeof command === 'string' && !command.includes('\n') && (
      /^[^\s"]+$/.test(command) || /^(?:[a-zA-Z]:[\\/]|[\\/]|(?:\.\.?[\\/])|[\w.-]+[\\/])/.test(command.trim())
    );
    const path = isPath ? command.trim().match(/^(.*[\\/])?([^\\/]+)$/) : null;
    if (path) {
      label.classList.add('is-path');
      const file = document.createElement('span');
      file.className = 'tool-file';
      file.textContent = path[2];
      const dir = document.createElement('span');
      dir.className = 'tool-dir';
      dir.textContent = (path[1] || '').replace(/[\\/]$/, '');
      label.append(file, dir);
    } else if (intent && (kind === 'shell' || kind === 'other') && !skills.length) {
      // Gemini says in its own words what a step is for. That is the row; the command itself is the first thing inside the card.
      label.textContent = intent;
      label.title = `${intent}\n\n${command || ''}`.trim();
      details.classList.add('has-summary');
    } else {
      label.textContent = skills.length ? skills.join(', ') : name === 'web_search' ? (command || '').replaceAll('\n', ' · ') : command || '';
    }
    // Clicking the name (or the small icon beside it) shows what the agent is looking at; the rest of the row still folds the card.
    const target = previewOnly ? null : window.toolTargets?.cardTarget(kind, command) || null;
    let peekButton = null;
    if (target) {
      details.dataset.peek = target.type;
      if (target.type === 'file' || target.type === 'image' || target.type === 'audio' || target.type === 'video') details.dataset.path = target.value;
      const hit = label.querySelector('.tool-file');
      if (hit) hit.classList.add('tool-hit');
      else { const link = document.createElement('span'); link.className = 'tool-hit'; link.textContent = label.textContent; label.replaceChildren(link); }
      label.title = `${PEEK_TITLES[target.type]}: ${command}`;
      peekButton = document.createElement('button');
      peekButton.type = 'button';
      peekButton.className = 'tool-peek';
      peekButton.title = PEEK_TITLES[target.type];
      peekButton.setAttribute('aria-label', `${PEEK_TITLES[target.type]}: ${command}`);
      peekButton.innerHTML = PEEK_ICONS[target.type];
      const act = (event) => { event.preventDefault(); event.stopPropagation(); peek(target, details); };
      peekButton.addEventListener('click', act);
      label.addEventListener('click', (event) => { if (event.target.closest('.tool-hit')) act(event); });
    }
    const meta = document.createElement('span');
    meta.className = 'tool-meta';
    const time = document.createElement('span');
    time.className = 'tool-time';
    const initialMs = done ? Number(durationMs) : Date.now() - startMs;
    if (Number.isFinite(initialMs) && initialMs >= 1000) time.textContent = formatDuration(initialMs);
    const state = document.createElement('span');
    state.className = 'tool-state';
    const trail = document.createElement('span');
    trail.className = 'tool-trail';
    trail.append(meta, time, state);

    if (output && (typeof output.added === 'number' || typeof output.removed === 'number')) {
      const stat = document.createElement('span');
      stat.className = 'diff-stat';
      const add = document.createElement('span');
      add.className = 'diff-add';
      add.textContent = `+${output.added || 0}`;
      const del = document.createElement('span');
      del.className = 'diff-del';
      del.textContent = `-${output.removed || 0}`;
      stat.append(add, del);
      trail.appendChild(stat);
    }
    const chevron = document.createElement('span');
    chevron.className = 'tool-chevron';
    chevron.setAttribute('aria-hidden', 'true');
    chevron.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="m4 6 4 4 4-4"/></svg>';
    summary.append(icon, tool, label, ...(peekButton ? [peekButton] : []), trail, chevron);
    details.appendChild(summary);

    const body = document.createElement('div');
    body.className = 'tool-body';
    if (kind === 'skill' && SHELL_TOOLS.test(name) && !host) {
      const full = document.createElement('div');
      full.className = 'agents-tool-command';
      full.textContent = command;
      details.appendChild(full);
    }
    if (details.classList.contains('has-summary') && command && kind !== 'shell') { // a shell card's own view starts with `$ command`
      const full = document.createElement('div');
      full.className = 'agents-tool-command';
      full.textContent = command;
      details.appendChild(full);
    }
    if (diffLines || output?.lazy?.diff) details.dataset.diff = '1'; // the diff is drawn when the card opens (ensureToolView)
    else body.textContent = (output && output.text) || '';
    // A long output or diff arrives lazily; the rest is fetched when the card opens (see 'toolOutput').
    if (output?.lazy && !diffLines) { lazyToolOutputs.set(details, output.lazy); details.classList.add('is-lazy'); }
    details.appendChild(body);
    if (kind === 'todo') {
      const collapseTodo = (focusSummary = false) => {
        if (!details.open || details.classList.contains('is-closing')) return;
        details.dataset.userCollapsed = '1';
        collapseTodoCard(details, {
          onDone: () => { if (focusSummary) summary.focus?.({ preventScroll: true }); },
        });
      };
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'todo-close';
      closeBtn.title = 'Collapse';
      closeBtn.setAttribute('aria-label', 'Collapse checklist');
      closeBtn.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 10 8 6 12 10"/></svg>';
      closeBtn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        collapseTodo(event.detail === 0);
      });
      details.appendChild(closeBtn);
      body.addEventListener('click', (event) => {
        if (event.target.closest('a, button')) return;
        if (window.getSelection?.()?.toString()) return;
        collapseTodo(false);
      });
    }
    details.addEventListener('toggle', () => {
      if (details.open) {
        if (kind === 'todo') delete details.dataset.userCollapsed;
        if (!requestFullOutput(details)) ensureToolView(details);
      }
    });
    // A picture shows itself when the card opens, so you see what the agent saw without another click.
    if (target && ['image', 'audio', 'video'].includes(target.type)) {
      details.addEventListener('toggle', () => {
        if (!details.open || details.querySelector('.tool-thumb, .tool-media-wrap, .tool-thumb-note')) return;
        const media = buildToolMedia(target);
        if (media) details.insertBefore(media, body);
      });
    }
    if (/^(Grep|Glob)$/.test(toolDisplayName(name, kind))) details.dataset.results = '1';
    if (host) { host.appendChild(details); return details; }
    turnHost().appendChild(details);
    if (toolId) toolCards.set(toolId, details);
    scrollTranscriptToEnd();
    return details;
  }
  function updateToolProgress(card, { output, sequence, append }) {
    if (!card?.classList.contains('is-running') || card.dataset.diff) return;
    const info = toolInfo.get(card);
    if (Number.isInteger(sequence)) {
      if (sequence <= (info.outputSequence ?? -1)) return;
      output = ((info.outputSequence == null ? '' : info.progressOutput) + output).slice(-16000);
      info.outputSequence = sequence;
    } else if (append) {
      output = ((info.progressOutput || '') + String(output || '')).slice(-16000);
    } else if (info.outputSequence != null) return; // Copilot sends both formats during migration.
    info.progressOutput = output;
    resetToolView(card, output);
  }

  function renderToolImages(card, images) {
    if (!card || !Array.isArray(images) || !images.length) return;
    const body = card.querySelector('.tool-body');
    if (!body) return;
    card.querySelector('.tool-thumbs')?.remove();
    const wrap = document.createElement('div');
    wrap.className = 'tool-thumbs';
    for (let i = 0; i < images.length; i++) {
      const item = images[i];
      if (!item?.mime || !item?.data) continue;
      const uri = `data:${item.mime};base64,${item.data}`;
      const caption = `${card.querySelector('.tool-name')?.textContent || 'Tool'} image${images.length > 1 ? ` ${i + 1}` : ''}`;
      const thumb = document.createElement('button');
      thumb.type = 'button';
      thumb.className = 'tool-thumb';
      thumb.title = 'Preview picture';
      const img = document.createElement('img');
      img.src = uri;
      img.alt = caption;
      img.draggable = false;
      thumb.append(img);
      thumb.addEventListener('click', () => openLightbox(uri, caption, false, { uri, name: caption }));
      wrap.append(thumb);
    }
    if (wrap.childElementCount) card.insertBefore(wrap, body);
  }

  function extractMcpApp(raw) {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed.startsWith('{') || trimmed.length > 200000) return null;
    let parsed;
    try { parsed = JSON.parse(trimmed); } catch { return null; }
    if (!parsed || typeof parsed !== 'object') return null;
    const ui = parsed._meta?.ui || (parsed.type === 'mcp_app' ? parsed : null);
    const html = typeof ui?.html === 'string' ? ui.html
      : (typeof parsed.uri === 'string' && parsed.uri.startsWith('ui://') && typeof parsed.html === 'string' ? parsed.html : null);
    if (!html) return null;
    return {
      title: String(ui?.title || parsed.title || 'MCP App').slice(0, 80),
      html,
      height: Math.max(120, Math.min(480, Number(ui?.height) || 220)),
    };
  }

  function renderMcpAppCard(card, app) {
    const body = card.querySelector('.tool-body');
    if (!body) return;
    card.querySelector('.mcp-app-card')?.remove();
    card.classList.add('has-mcp-app');
    card.insertBefore(buildMcpAppEl(app), body);
  }

  function buildMcpAppEl(app) {
    const wrap = document.createElement('div');
    wrap.className = 'mcp-app-card';
    const head = document.createElement('div');
    head.className = 'mcp-app-head';
    head.append(
      Object.assign(document.createElement('span'), { className: 'mcp-app-title', textContent: app.title }),
      Object.assign(document.createElement('span'), { className: 'mcp-app-badge', textContent: 'Sandboxed MCP UI' }),
    );
    const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:;">`;
    const themeStyle = `<style>:root{color-scheme:${document.body.classList.contains('vscode-light') ? 'light' : 'dark'};}body{margin:10px;font:12.5px/1.45 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:transparent;color:${document.body.classList.contains('vscode-light') ? '#1c1d22' : '#e6e8ef'};}</style>`;
    const doc = `<!doctype html><html><head><meta charset="utf-8">${csp}${themeStyle}</head><body>${app.html}</body></html>`;
    const frame = document.createElement('iframe');
    frame.className = 'mcp-app-frame';
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.title = app.title;
    frame.style.height = `${app.height}px`;
    frame.src = `data:text/html;charset=utf-8,${encodeURIComponent(doc)}`;
    wrap.append(head, frame);
    return wrap;
  }

  function isLoopbackPreviewUrl(raw) {
    try {
      const parsed = new URL(String(raw || '').trim());
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
      if (parsed.username || parsed.password) return false;
      const host = parsed.hostname.toLowerCase();
      return (host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1') && Number(parsed.port) > 0;
    } catch { return false; }
  }

  function renderLivePreviewCard(preview, hostEl = null) {
    if (!preview || !isLoopbackPreviewUrl(preview.url)) return null;
    clearEmptyState();
    const turn = hostEl?.closest?.('.turn') || currentTurnEl || transcriptEl.querySelector('.turn:last-child') || transcriptEl;
    if (!turn) return null;
    const title = String(preview.title || (preview.kind === 'cad' ? 'Live CAD Viewer' : 'Live Preview'));
    const displayUrl = String(preview.displayUrl || preview.url.replace(/[?&]token=[^&]*/gi, '').replace(/^https?:\/\//i, ''));
    const kind = preview.kind === 'cad' ? 'cad' : 'web';

    // Reuse one live preview card per assistant turn so repeated cad_run / cad_show updates stay clean.
    let card = turn.querySelector('.live-preview-card');
    if (card) {
      card._preview = { url: preview.url, title, displayUrl, kind };
      card.dataset.kind = kind;
      card.querySelector('.live-preview-title').textContent = title;
      const urlEl = card.querySelector('.live-preview-url');
      urlEl.textContent = displayUrl;
      urlEl.title = displayUrl;
      const frame = card.querySelector('.live-preview-frame');
      if (frame && !frame.hidden && frame.src !== preview.url) frame.src = preview.url;
      return card;
    }

    card = document.createElement('div');
    card.className = 'live-preview-card';
    card.dataset.kind = kind;
    card._preview = { url: preview.url, title, displayUrl, kind };

    const bar = document.createElement('div');
    bar.className = 'live-preview-bar';

    const ident = document.createElement('div');
    ident.className = 'live-preview-ident';
    const dot = document.createElement('span');
    dot.className = 'live-preview-dot';
    dot.setAttribute('aria-hidden', 'true');
    const icon = document.createElement('span');
    icon.className = 'live-preview-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML = kind === 'cad'
      ? '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 1.8 13.8 5v6L8 14.2 2.2 11V5z"/><path d="M2.2 5 8 8.2 13.8 5M8 8.2v6"/></svg>'
      : '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="12" height="10" rx="2"/><path d="M2 6h12"/></svg>';
    const copy = document.createElement('div');
    copy.className = 'live-preview-copy';
    const titleEl = Object.assign(document.createElement('span'), { className: 'live-preview-title', textContent: title });
    const urlEl = Object.assign(document.createElement('span'), { className: 'live-preview-url', textContent: displayUrl, title: displayUrl });
    copy.append(titleEl, urlEl);
    ident.append(dot, icon, copy);

    const actions = document.createElement('div');
    actions.className = 'live-preview-actions';

    const besideBtn = document.createElement('button');
    besideBtn.type = 'button';
    besideBtn.className = 'live-preview-btn is-primary';
    besideBtn.textContent = 'Open beside chat';
    besideBtn.addEventListener('click', () => {
      const cur = card._preview;
      vscode.postMessage({ type: 'openLivePreview', url: cur.url, title: cur.title, displayUrl: cur.displayUrl, kind: cur.kind, preserveFocus: false });
    });

    const inlineBtn = document.createElement('button');
    inlineBtn.type = 'button';
    inlineBtn.className = 'live-preview-btn';
    inlineBtn.textContent = 'Preview here';
    inlineBtn.setAttribute('aria-expanded', 'false');

    const reloadBtn = document.createElement('button');
    reloadBtn.type = 'button';
    reloadBtn.className = 'live-preview-icon-btn';
    reloadBtn.title = 'Reload inline preview';
    reloadBtn.setAttribute('aria-label', 'Reload inline preview');
    reloadBtn.hidden = true;
    reloadBtn.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 8a5 5 0 1 1-1.4-3.5L13 6M13 2.5V6H9.5"/></svg>';

    const extBtn = document.createElement('button');
    extBtn.type = 'button';
    extBtn.className = 'live-preview-icon-btn';
    extBtn.title = 'Open in external browser';
    extBtn.setAttribute('aria-label', 'Open in external browser');
    extBtn.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 3.5H3.5v9h9v-3M9.5 2.5h4v4M13.5 2.5 7 9"/></svg>';
    extBtn.addEventListener('click', () => {
      vscode.postMessage({ type: 'openUrl', url: card._preview.url });
    });

    const stage = document.createElement('div');
    stage.className = 'live-preview-stage';
    stage.hidden = true;
    const frame = document.createElement('iframe');
    frame.className = 'live-preview-frame';
    frame.title = title;
    frame.setAttribute('allow', 'local-network-access; fullscreen; clipboard-read; clipboard-write');
    frame.hidden = true;
    stage.append(frame);

    inlineBtn.addEventListener('click', () => {
      const opening = stage.hidden;
      stage.hidden = !opening;
      frame.hidden = !opening;
      reloadBtn.hidden = !opening;
      inlineBtn.setAttribute('aria-expanded', String(opening));
      inlineBtn.textContent = opening ? 'Hide preview' : 'Preview here';
      card.classList.toggle('is-expanded', opening);
      if (opening) {
        if (frame.src !== card._preview.url) frame.src = card._preview.url;
      } else {
        frame.src = 'about:blank';
      }
    });
    reloadBtn.addEventListener('click', () => {
      const target = card._preview.url;
      frame.src = 'about:blank';
      setTimeout(() => { if (!frame.hidden) frame.src = target; }, 20);
    });

    actions.append(besideBtn, inlineBtn, reloadBtn, extBtn);
    bar.append(ident, actions);
    card.append(bar, stage);
    turn.appendChild(card);
    if (!restoringHistory) scrollTranscriptToEnd();
    return card;
  }

  window.addEventListener('message', (event) => {
    const data = event.data;
    if (!data || data.type !== 'mcpAppSubmit' || typeof data.text !== 'string') return;
    const frames = [...document.querySelectorAll('.mcp-app-frame')];
    if (!frames.some((frame) => frame.contentWindow === event.source)) return;
    const text = data.text.trim().slice(0, 4000);
    if (!text) return;
    promptInput.value = text;
    autoGrow();
    renderComposerState();
    promptInput.focus();
    if (data.submit === true) sendPrompt();
  });

  function finishToolCard(card, { name, command, output, error, durationMs, images }) {
    if (!card) return;
    const startedAt = Number(card.dataset.startedAt);
    delete card.dataset.startedAt;
    const elapsed = Number.isFinite(Number(durationMs)) ? Number(durationMs) : (startedAt > 0 ? Date.now() - startedAt : 0);
    const time = card.querySelector('.tool-time');
    if (time) time.textContent = elapsed >= 1000 ? formatDuration(elapsed) : '';
    card.dataset.durationMs = String(Math.round(elapsed));
    card.classList.remove('is-running');
    if (pendingEl.isConnected) renderPendingClock();
    card.classList.toggle('is-error', Boolean(error));
    const body = card.querySelector('.tool-body');
    const info = toolInfo.get(card);
    output ||= info?.progressOutput;
    if (info?.kind === 'web' && name) {
      info.name = name;
      card.querySelector('.tool-name').textContent = toolDisplayName(name, info.kind);
      if (command && command !== info.command) {
        info.command = command;
        const label = card.querySelector('.tool-label');
        (label.querySelector('.tool-hit') || label).textContent = name === 'web_search' ? command.replaceAll('\n', ' · ') : command;
        label.title = command;
      }
    }
    // TaskStop/KillShell returns the stopped command in its result; show it on the row once the step finishes.
    if (card.classList.contains('tool-stop')) {
      const info = toolInfo.get(card);
      const stopped = window.toolFormat?.stopTarget?.(output, info?.command || '');
      if (stopped) {
        if (info) info.command = stopped;
        const label = card.querySelector('.tool-label');
        if (label) { label.textContent = stopped; label.title = stopped; }
      }
    }
    // A diff card keeps its diff; only a failure replaces it with the reason.
    if (error && output && toolInfo.get(card)) toolInfo.get(card).diffLines = null;
    if (body && (!card.dataset.diff || (error && output))) resetToolView(card, output || '');
    if (Array.isArray(images) && images.length) renderToolImages(card, images);
    const mcpApp = !error ? extractMcpApp(output) : null;
    if (mcpApp) renderMcpAppCard(card, mcpApp);
    // What came back, at a glance: lines read, results found.
    const meta = card.querySelector('.tool-meta');
    const lines = typeof output === 'string' && output.trim() && !/^No (matches|files) found/i.test(output.trim()) ? output.trim().split('\n').length : 0;
    if (meta && !error && lines && (card.classList.contains('tool-read') || card.classList.contains('tool-search'))) {
      meta.textContent = card.classList.contains('tool-read') ? `${lines} ${lines === 1 ? 'line' : 'lines'}` : `${lines} ${lines === 1 ? 'result' : 'results'}`;
    }
    const keepOpen = (openTodo === card || (card.classList.contains('tool-todo') && !card.dataset.userCollapsed)) && card.open;
    card.open = keepOpen || Boolean(mcpApp) || Boolean(TOOL_PREFS.openFailed && error && output);
    if (card.open) ensureToolView(card);
  }


  // P16-I: an agent CLI missing on this workstation gets a setup card
  // (what was checked, a re-probe, the install command) instead of a raw
  // spawn ENOENT dumped into the transcript as if the model had said it.
  const INSTALL_HINTS = {
    claude: 'npm install -g @anthropic-ai/claude-code',
    codex: 'npm install -g @openai/codex',
  };
  const WARN_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 1.75 15 14.25H1z"/><path d="M8 6.25v3.5"/><path d="M8 11.9v.1"/></svg>';
  function appendBinaryMissingCard({ agent, checked }) {
    clearEmptyState();
    const card = document.createElement('div');
    card.className = 'setup-card';
    card.dataset.agent = agent;
    const head = document.createElement('div');
    head.className = 'setup-head';
    head.innerHTML = WARN_SVG;
    const title = document.createElement('span');
    title.textContent = `Agent Binary Not Found: "${agent}"`;
    head.append(title);

    const paths = document.createElement('details');
    paths.className = 'setup-paths';
    const summary = document.createElement('summary');
    summary.textContent = `Checked ${checked.length} location${checked.length === 1 ? '' : 's'}`;
    const list = document.createElement('ul');
    for (const file of checked) { const li = document.createElement('li'); li.textContent = file; list.append(li); }
    paths.append(summary, list);

    const actions = document.createElement('div');
    actions.className = 'approval-actions';
    const locateBtn = document.createElement('button');
    locateBtn.type = 'button';
    locateBtn.className = 'approval-btn setup-locate';
    locateBtn.textContent = 'Auto-Locate';
    locateBtn.addEventListener('click', () => {
      locateBtn.disabled = true;
      locateBtn.textContent = 'Searching\u2026';
      vscode.postMessage({ type: 'locateBinaries', agent });
    });
    actions.append(locateBtn);
    const hint = INSTALL_HINTS[agent];
    if (hint) {
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'approval-btn setup-copy';
      copyBtn.textContent = 'Copy install command';
      copyBtn.title = hint;
      copyBtn.addEventListener('click', () => {
        navigator.clipboard.writeText(hint).then(() => showToast(`Copied: ${hint}`), () => showToast(hint));
      });
      actions.append(copyBtn);
    }
    const note = document.createElement('div');
    note.className = 'setup-note';
    if (hint) {
      const code = document.createElement('code');
      code.textContent = hint;
      note.append('Install it with ', code, ', or put it on PATH, then Auto-Locate.');
    } else {
      note.textContent = 'Install the Antigravity CLI (agy) or put it on PATH, then Auto-Locate.';
    }
    card.append(head, paths, note, actions);
    turnHost().appendChild(card);
    card.scrollIntoView({ block: 'end', behavior: REDUCED_MOTION.matches ? 'auto' : 'smooth' });
  }

  const RETRY_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13.25 8a5.25 5.25 0 1 1-1.54-3.71"/><path d="M13.25 2.25v3.5h-3.5"/></svg>';
  const WIFI_OFF_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 2l12 12"/><path d="M5.7 5.7A7.2 7.2 0 0 0 1.8 7.5"/><path d="M14.2 7.5a7.2 7.2 0 0 0-5.4-2.1"/><path d="M4.2 9.9a4.4 4.4 0 0 1 4.2-1.1"/><path d="M11.8 9.9a4.4 4.4 0 0 0-.6-.5"/><circle cx="8" cy="12.6" r="0.85" fill="currentColor" stroke="none"/></svg>';

  function appendUpstreamErrorCard({ agent, detail, kind, account, url, replaceReply }) {
    const verify = kind === 'verify';
    const offline = kind === 'offline' || (!verify && navigator.onLine === false);
    const network = !verify && !offline && /\b(?:ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|ERR_NETWORK|ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED)\b|fetch failed|socket hang up|network|no internet|no such host|dial tcp|connection (?:refused|reset|timed out|error)|disconnected|no response from/i.test(detail || '');
    const providerName = AGENT_NAMES[agent] || agent || 'The model';
    clearEmptyState();
    const card = document.createElement('div');
    card.className = `setup-card is-upstream${offline ? ' is-offline' : ''}`;
    const head = document.createElement('div');
    head.className = 'setup-head';
    head.innerHTML = offline ? WIFI_OFF_SVG : WARN_SVG;
    const title = document.createElement('span');
    title.textContent = verify
      ? `${account || 'This Antigravity account'} needs verifying at Google`
      : offline
      ? 'No Wi-Fi or internet connection'
      : network
      ? `Could not reach ${providerName}`
      : `${providerName} is unavailable right now`;
    head.append(title);
    const note = document.createElement('div');
    note.className = 'setup-note';
    note.textContent = verify
      ? 'Google refuses every request from this account until it is verified. Verify it in your browser, or switch accounts in Settings, then retry.'
      : offline
      ? `${providerName} could not be reached because this device appears to be offline. Reconnect to Wi-Fi or the internet, then retry.`
      : network
      ? 'Network connection failed after automatic retries. Check your Wi-Fi or internet connection, then retry.'
      : /selected model is at capacity/i.test(detail)
      ? 'The selected model is still at capacity after two automatic retries. Retry later or choose another model.'
      : 'The upstream service is unavailable after two automatic retries. Try again later.';
    const raw = document.createElement('details');
    raw.className = 'setup-paths';
    const summary = document.createElement('summary');
    summary.textContent = 'Error details';
    const pre = document.createElement('pre');
    pre.textContent = detail;
    raw.append(summary, pre);
    const actions = document.createElement('div');
    actions.className = 'approval-actions';
    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.className = 'approval-btn setup-locate';
    retryBtn.innerHTML = RETRY_SVG;
    retryBtn.append('Retry');
    retryBtn.disabled = !lastTurn;
    retryBtn.addEventListener('click', () => {
      if (busy || !lastTurn) return;
      card.remove();
      dispatchTurn({ ...lastTurn, retry: true });
    });
    if (verify) {
      const verifyBtn = document.createElement('button');
      verifyBtn.type = 'button';
      verifyBtn.className = 'approval-btn setup-locate';
      verifyBtn.textContent = 'Verify account';
      verifyBtn.addEventListener('click', () => vscode.postMessage({ type: 'openUrl', url: url || 'https://support.google.com/accounts?p=al_alert' }));
      actions.append(verifyBtn);
    }
    actions.append(retryBtn);
    card.append(head, note, ...(detail ? [raw] : []), actions);
    const replaced = replaceReply && (turnHost().querySelector(':scope > .msg-assistant:last-of-type') || transcriptEl.querySelector('.turn:last-of-type > .msg-assistant:last-of-type'));
    if (replaced) replaced.replaceWith(card);
    else turnHost().appendChild(card);
    card.scrollIntoView({ block: 'end', behavior: REDUCED_MOTION.matches ? 'auto' : 'smooth' });
  }

  window.addEventListener('online', () => {
    for (const card of transcriptEl.querySelectorAll('.setup-card.is-offline:not(.is-back-online)')) {
      card.classList.add('is-back-online');
      const title = card.querySelector('.setup-head span');
      if (title) title.textContent = 'Back online';
      const note = card.querySelector('.setup-note');
      if (note) note.textContent = 'Connection restored — click Retry to resend your message.';
    }
  });

  function resolveBinaryCards(results) {
    for (const result of results || []) {
      for (const card of transcriptEl.querySelectorAll(`.setup-card[data-agent="${result.agent}"]`)) {
        const btn = card.querySelector('.setup-locate');
        if (result.path) {
          card.classList.add('resolved');
          const status = document.createElement('div');
          status.className = 'approval-status';
          status.textContent = `Found: ${result.path}. Send your message again.`;
          card.querySelector('.approval-actions').replaceWith(status);
        } else if (btn) {
          btn.disabled = false;
          btn.textContent = 'Auto-Locate';
          showToast(`Still no "${result.agent}" binary on this machine.`, { error: true });
        }
      }
    }
  }

  const AGENT_TITLES = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini' };
  const pendingCards = new Map(); // actionId -> card, for expiry
  function settleCard(card, text, tone) {
    card.classList.add('resolved', `is-${tone}`);
    card.querySelectorAll('button, input').forEach((el) => { el.disabled = true; });
    if (card.matches('.question-card')) {
      // Folds to one row: the question's tag and the answer; click it to see everything again.
      card.querySelector('.question-title').textContent = card.dataset.label;
      card.querySelector('.question-answer').textContent = text;
      card.open = false;
      return;
    }
    let status = card.querySelector('.approval-status');
    if (!status) {
      status = document.createElement('div');
      status.className = 'approval-status';
      card.appendChild(status);
    }
    status.textContent = text;
  }

  // Permission request: what, exactly, the agent wants to do, with the
  // command or file shown verbatim so the decision is informed.
  function appendApprovalCard({ agent, description, actionId, tool, command, file, preview, canAlwaysAllow }) {
    clearEmptyState();
    const card = document.createElement('div');
    card.className = 'approval-card';
    card.dataset.actionId = actionId;
    card.setAttribute('role', 'group');

    const head = document.createElement('div');
    head.className = 'approval-head';
    head.innerHTML = '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 1.75 13.5 4v4c0 3-2.3 5.4-5.5 6.25C4.8 13.4 2.5 11 2.5 8V4z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M8 5.5v3M8 10.6v.1" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
    const title = document.createElement('span');
    title.className = 'approval-title';
    title.textContent = `${AGENT_TITLES[agent] || 'The agent'} wants to use `;
    const pill = document.createElement('span');
    pill.className = 'approval-tool';
    pill.textContent = toolDisplayName(tool, toolKind(tool)) || tool || 'a tool';
    title.appendChild(pill);
    head.appendChild(title);
    card.appendChild(head);

    if (description && description !== file && description !== command) {
      const desc = document.createElement('div');
      desc.className = 'approval-text';
      desc.textContent = description;
      card.appendChild(desc);
    }
    const target = command || file;
    if (target || preview) {
      const pre = document.createElement('pre');
      pre.className = 'approval-preview';
      pre.textContent = [target, preview && preview !== target ? preview : ''].filter(Boolean).join('\n\n');
      card.appendChild(pre);
    }

    const actions = document.createElement('div');
    actions.className = 'approval-actions';
    const button = (label, cls, onClick) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `approval-btn ${cls}`;
      btn.textContent = label;
      btn.addEventListener('click', onClick);
      actions.appendChild(btn);
      return btn;
    };
    const resolve = (approved, always) => {
      const settled = { text: approved ? (always ? 'Allowed for this session' : 'Allowed') : 'Denied', tone: approved ? 'allowed' : 'denied' }; // other windows on this chat settle theirs the same way
      vscode.postMessage({ type: 'approvalResponse', approved, always, actionId, settled });
      pendingCards.delete(actionId);
      settleCard(card, settled.text, settled.tone);
      promptInput.focus();
    };
    const allow = button('Allow', 'approval-approve', () => resolve(true, false));
    if (canAlwaysAllow) button('Allow for session', 'approval-always', () => resolve(true, true));
    button('Deny', 'approval-reject', () => resolve(false, false));
    card.appendChild(actions);
    // Keyboard: Enter allows, Escape denies, while the card has focus.
    card.tabIndex = -1;
    card.addEventListener('keydown', (event) => {
      if (card.classList.contains('resolved')) return;
      if (event.key === 'Escape') { event.preventDefault(); resolve(false, false); }
    });
    turnHost().appendChild(card);
    pendingCards.set(actionId, card);
    scrollTranscriptToEnd();
    allow.focus({ preventScroll: true });
  }

  // AskUserQuestion: one block per question, options as tappable pills
  // (radio or multi-select), plus a free "Other" answer.
  function appendQuestionCard({ agent, actionId, questions, deferred = false, modelId, settled: storedSettlement }) {
    clearEmptyState();
    // A <details> like the tool steps: open while it waits, one summary row once answered, click to read it again.
    const card = document.createElement('details');
    card.className = 'question-card';
    card.open = true;
    card.dataset.actionId = actionId;
    card.dataset.deferred = String(deferred);
    card.dataset.label = questions[0]?.header || 'Question';
    const answers = new Map();
    const submit = document.createElement('button');
    submit.type = 'button';
    submit.className = 'approval-btn approval-approve question-submit';
    submit.textContent = 'Send answer';

    const head = document.createElement('summary');
    head.className = 'question-summary';
    head.innerHTML = '<span class="question-icon"><svg class="icon-ask" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M6.2 6.2a1.9 1.9 0 1 1 2.7 1.7c-.6.3-.9.7-.9 1.3M8 11.6v.1" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg><svg class="icon-done" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m4 8.4 2.7 2.6L12 5.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></span><span class="question-title"></span><span class="question-progress" aria-live="polite"></span><span class="question-answer"></span><svg class="question-chevron" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m6 3.5 4.5 4.5L6 12.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    head.querySelector('.question-title').textContent = `${AGENT_TITLES[agent] || 'The agent'} has a question`;
    const progressEl = head.querySelector('.question-progress');
    const refresh = () => {
      const answered = questions.filter((q) => (answers.get(q.question) || []).length > 0).length;
      submit.disabled = answered < questions.length;
      if (progressEl) progressEl.textContent = questions.length > 1 ? `${answered} of ${questions.length}` : '';
    };
    head.addEventListener('click', (event) => { if (!card.classList.contains('resolved')) event.preventDefault(); }); // only foldable once answered
    card.appendChild(head);
    const body = document.createElement('div');
    body.className = 'question-body';
    card.appendChild(body);

    questions.forEach((q, qi) => {
      const block = document.createElement('div');
      block.className = 'question-block';
      if (q.header) {
        const chip = document.createElement('span');
        chip.className = 'question-chip';
        chip.textContent = q.header;
        block.appendChild(chip);
      }
      const text = document.createElement('div');
      text.className = 'question-text';
      text.textContent = q.question;
      block.appendChild(text);
      const list = document.createElement('div');
      list.className = q.multiSelect ? 'question-options' : 'question-options pill-track'; // a single choice gets the gliding pill
      list.setAttribute('role', q.multiSelect ? 'group' : 'radiogroup');
      list.setAttribute('aria-label', q.question);
      const pick = (label, on) => {
        const current = new Set(answers.get(q.question) || []);
        if (!q.multiSelect) current.clear();
        if (on) current.add(label); else current.delete(label);
        answers.set(q.question, [...current]);
        list.querySelectorAll('.question-option').forEach((b) => b.setAttribute('aria-checked', String(current.has(b.dataset.label))));
        refresh();
      };
      (q.options || []).forEach((opt) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'question-option';
        btn.dataset.label = opt.label;
        btn.setAttribute('role', q.multiSelect ? 'checkbox' : 'radio');
        btn.setAttribute('aria-checked', 'false');
        const radio = document.createElement('span');
        radio.className = 'question-radio';
        if (q.multiSelect) radio.innerHTML = '<svg viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="m2.5 6.2 2.3 2.3 4.7-5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
        btn.appendChild(radio);
        // Leading or trailing "(Recommended)" becomes a subtle inline tag; the answer sent back still carries the full label.
        const recRe = /^(?:\s*\(Recommended\)\s*)|(?:\s*\(Recommended\)\s*)$/i;
        const recommended = recRe.test(opt.label);
        const l = document.createElement('span');
        l.className = 'question-option-label';
        l.textContent = recommended ? opt.label.replace(/^\s*\(Recommended\)\s*/i, '').replace(/\s*\(Recommended\)\s*$/i, '') : opt.label;
        if (recommended) {
          l.appendChild(document.createTextNode(' '));
          const tag = document.createElement('span');
          tag.className = 'question-tag';
          tag.textContent = 'Recommended';
          l.appendChild(tag);
        }
        btn.appendChild(l);
        if (opt.description) {
          const d = document.createElement('span');
          d.className = 'question-option-desc';
          d.textContent = opt.description;
          btn.appendChild(d);
        }
        btn.addEventListener('click', () => pick(opt.label, btn.getAttribute('aria-checked') !== 'true'));
        list.appendChild(btn);
      });
      block.appendChild(list);
      const other = document.createElement('input');
      other.className = 'question-other';
      other.placeholder = 'Other answer\u2026';
      other.setAttribute('aria-label', `Other answer for: ${q.question}`);
      other.addEventListener('input', () => {
        const label = other.value.trim();
        const current = (answers.get(q.question) || []).filter((a) => (q.options || []).some((o) => o.label === a));
        if (!q.multiSelect && label) list.querySelectorAll('.question-option').forEach((b) => b.setAttribute('aria-checked', 'false'));
        answers.set(q.question, label ? (q.multiSelect ? [...current, label] : [label]) : q.multiSelect ? current : []);
        refresh();
      });
      other.addEventListener('keydown', (event) => { if (event.key === 'Enter' && !submit.disabled) submit.click(); });
      block.appendChild(other);
      body.appendChild(block);
      if (qi === 0) queueMicrotask(() => list.querySelector('.question-option')?.focus({ preventScroll: true }));
    });

    const actions = document.createElement('div');
    actions.className = 'approval-actions';
    const skip = document.createElement('button');
    skip.type = 'button';
    skip.className = 'approval-btn approval-reject';
    skip.textContent = 'Skip';
    actions.append(submit, skip);
    body.appendChild(actions);
    submit.addEventListener('click', () => {
      const payload = Object.fromEntries(questions.map((q) => [q.question, (answers.get(q.question) || []).join(', ')]));
      const settled = { text: Object.values(payload).join(' \u00b7 '), tone: 'allowed' };
      if (deferred) {
        // The host settles the card and puts its answer ahead of queued work atomically.
        vscode.postMessage({ type: 'deferredQuestionSettled', actionId, settled, answers: payload, verify: autoVerify });
        pendingCards.delete(actionId);
      } else {
        vscode.postMessage({ type: 'questionResponse', actionId, answers: payload, settled });
        pendingCards.delete(actionId);
      }
      settleCard(card, settled.text, settled.tone);
      promptInput.focus();
    });
    skip.addEventListener('click', () => {
      if (deferred) {
        vscode.postMessage({ type: 'deferredQuestionSettled', actionId, settled: { text: 'Skipped', tone: 'denied' } });
        pendingCards.delete(actionId);
      }
      if (!deferred) {
        vscode.postMessage({ type: 'approvalResponse', approved: false, actionId, settled: { text: 'Skipped', tone: 'denied' } });
        pendingCards.delete(actionId);
      }
      settleCard(card, 'Skipped', 'denied');
    });
    refresh();
    turnHost().appendChild(card);
    if (storedSettlement) settleCard(card, storedSettlement.text, storedSettlement.tone);
    else pendingCards.set(actionId, card);
    scrollTranscriptToEnd();
  }

  function renderAuthHold(hold) {
    let card = transcriptEl.querySelector('.auth-hold');
    if (hold.cleared) { card?.remove(); return; }
    if (!card) {
      card = document.createElement('div');
      card.className = 'auth-hold';
      card.setAttribute('role', 'alert');
      transcriptEl.append(card);
    }
    const make = (tag, className, text) => { const el = document.createElement(tag); if (className) el.className = className; if (text) el.textContent = text; return el; };
    const icon = make('span', 'auth-hold-icon');
    icon.innerHTML = WARN_SVG;
    const body = make('div', 'auth-hold-body');
    body.append(make('strong', '', hold.title), make('span', '', hold.message));
    for (const step of hold.steps || []) body.append(make('span', 'auth-hold-step', step));
    if (hold.error) body.append(make('span', 'auth-hold-error', hold.error));
    const actions = make('div', 'auth-hold-actions');
    if (hold.button) {
      const primary = make('button', 'context-compact auth-hold-primary', hold.busy ? 'Waiting…' : hold.button);
      primary.type = 'button';
      primary.disabled = Boolean(hold.busy);
      primary.addEventListener('click', () => vscode.postMessage({ type: 'authAction', agent: hold.agent }));
      actions.append(primary);
    }
    const recheck = make('button', 'context-compact', 'Check again');
    recheck.type = 'button';
    recheck.addEventListener('click', () => vscode.postMessage({ type: 'authRecheck', agent: hold.agent }));
    actions.append(recheck);
    card.replaceChildren(icon, body, actions);
    scrollTranscriptToEnd();
  }

  const NOTICE_INFO_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="5.75"/><path d="M8 7.3v3.3m0-5.3v.1"/></svg>';
  const NOTICE_MEMORY_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" aria-hidden="true"><rect x="2" y="4.25" width="12" height="7.5" rx="1.5"/><path d="M5 7v2m3-2v2m3-2v2M5 12v1.5M8 12v1.5M11 12v1.5"/></svg>';
  function appendNotice(text, provider = null, { kind, detail, target } = {}) {
    const retry = !provider && /^Reconnecting\s*(?:\.{3}|…)?\s*(\d+)\s*\/\s*(\d+)\s*$/i.exec(text);
    if (retry) {
      kind = 'reconnecting';
      text = `Reconnecting · Attempt ${retry[1]} of ${retry[2]}`;
    }
    if (!target) clearEmptyState();
    const host = target || turnHost();
    const previous = host.lastElementChild === pendingEl ? pendingEl.previousElementSibling : host.lastElementChild;
    if (retry && previous?.matches('.chat-notice.is-reconnecting')) {
      previous.querySelector('.chat-notice-text').textContent = text;
      return;
    }
    const note = document.createElement('div');
    const isSchedule = !provider && /when usage resets|scheduled/i.test(text);
    const icon = kind === 'memory' ? NOTICE_MEMORY_SVG : kind === 'reconnecting' ? RETRY_SVG
      : kind === 'interrupted' ? STOP_SVG : isSchedule ? CLOCK_SVG : provider?.warning ? WARN_SVG : NOTICE_INFO_SVG;
    note.className = 'chat-notice';
    if (kind) note.classList.add(`is-${kind}`);
    if (isSchedule) note.classList.add('is-schedule');
    note.innerHTML = icon;
    if (kind === 'memory' || retry) note.setAttribute('role', 'status');
    if (detail) note.title = detail;
    const label = document.createElement('span');
    label.className = 'chat-notice-text';
    label.textContent = text;
    if (kind === 'memory') {
      const heading = document.createElement('strong');
      heading.textContent = 'Memory limit reached.';
      label.prepend(heading, ' ');
    }
    note.append(label);
    if (provider) {
      if (provider.detail) note.dataset.providerDetail = String(provider.detail);
      if (provider.warning) {
        note.classList.add('is-provider-warning');
      }
      if (provider.url) {
        const link = document.createElement('button');
        link.type = 'button';
        link.className = 'provider-notice-link';
        link.textContent = 'Open change';
        link.addEventListener('click', () => vscode.postMessage({ type: 'openUrl', url: provider.url }));
        note.append(link);
      }
    }
    host.appendChild(note);
    if (!target) scrollTranscriptToEnd();
  }
  function appendUnrenderedFlag({ agent, kind, signature, keys } = {}) {
    clearEmptyState();
    const flag = document.createElement('button');
    flag.type = 'button';
    flag.className = 'unrendered-flag';
    const label = { unmapped_event: 'Unrendered event', dropped_block: 'Partially rendered', empty_tool_target: 'Missing tool target' }[kind] || 'Unrendered';
    const keyHint = Array.isArray(keys) && keys.length ? ` · keys: ${keys.join(', ')}` : '';
    flag.title = `${label} (${agent || 'provider'}: ${signature || 'unknown'}${keyHint}). Click to open Logs and inspect the schema.`;
    flag.innerHTML = `<span class="unrendered-dot" aria-hidden="true"></span><span>${escapeHtml(label)}: <b>${escapeHtml(agent || 'cli')}</b> · ${escapeHtml(signature || 'unknown')}</span>`;
    flag.addEventListener('click', () => openLogs('warn'));
    turnHost().appendChild(flag);
    scrollTranscriptToEnd();
  }


  // ---------- P17-R: context window, one number ----------
  // The Thinking pill shows the active context while the agent works.
  const CONTEXT_LIMITS = { claude: 1000000, codex: 1000000, gemini: 1048576 };
  const kTokens = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : `${Math.max(1, Math.round(n / 1000))}k`);
  function renderContextGauge(context) {
    const tokens = context?.tokens || 0;
    const limit = context?.limit > 0 ? context.limit : CONTEXT_LIMITS[context?.agent] || 1000000; // the CLI's own window when it named one
    const remaining = Math.max(0, limit - tokens);
    const pct = Math.min(100, Math.round((tokens / limit) * 100));
    const isEst = context?.estimated ? '~' : '';
    pendingTokens.textContent = tokens ? `${isEst}${kTokens(tokens)} / ${kTokens(limit)} Token Context` : '';
    pendingTokens.title = `${context?.agent ? AGENT_NAMES[context.agent] || context.agent : 'Model'} context: ${tokens.toLocaleString()} tokens used (${pct}%), ${remaining.toLocaleString()} tokens remaining in ${limit.toLocaleString()} window.`;
  }
  const COMPACT_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path class="compact-arrow-top" d="M4 2.5 8 6l4-3.5"/><path class="compact-arrow-bottom" d="M4 13.5 8 10l4 3.5"/></svg>';
  const compactVisibility = new IntersectionObserver((entries) => {
    entries.forEach((entry) => entry.target.classList.toggle('is-visible', entry.isIntersecting));
  });
  // One status for both the hidden handoff and its thinking; it settles into the history divider.
  function appendCompactDivider(auto, active = false, outcome = 'complete') {
    const divider = document.createElement('div');
    divider.className = `compact-divider ${auto ? 'is-auto' : 'is-manual'}${active ? ' is-compacting' : ''}`;
    divider.dataset.completeLabel = auto ? 'Context auto-compacted' : 'Context compacted';
    divider.setAttribute('role', 'status');
    divider.innerHTML = `<span class="compact-status">${COMPACT_SVG}<span class="compact-label"></span><span class="compact-thinking" aria-hidden="true"${active ? '' : ' hidden'}><i></i><i></i><i></i></span></span>`;
    divider.querySelector('.compact-label').textContent = active ? 'Thinking · compacting context' : outcome === 'complete' ? divider.dataset.completeLabel : `Context compaction ${outcome}`;
    if (active) activeCompactDivider = divider;
    transcriptEl.appendChild(divider);
    if (active) compactVisibility.observe(divider);
    scrollTranscriptToEnd();
  }
  function appendContextReset(record) {
    clearEmptyState();
    const divider = document.createElement('div');
    divider.className = 'compact-divider is-auto is-settled';
    divider.dataset.kind = record.kind || '';
    divider.setAttribute('role', 'status');
    divider.innerHTML = `<span class="compact-status">${COMPACT_SVG}<span class="compact-label"></span></span><small></small>`;
    divider.querySelector('.compact-label').textContent = record.title || 'Context reset';
    divider.querySelector('small').textContent = record.detail || '';
    turnHost().appendChild(divider);
    scrollTranscriptToEnd();
  }
  function finishCompactDivider(outcome = 'complete') {
    if (!activeCompactDivider) return;
    const divider = activeCompactDivider;
    activeCompactDivider = null;
    compactVisibility.unobserve(divider);
    divider.classList.remove('is-compacting');
    divider.classList.add('is-settled');
    divider.querySelector('.compact-thinking').hidden = true;
    divider.querySelector('.compact-label').textContent = outcome === 'complete' && !divider.dataset.failed ? divider.dataset.completeLabel : `Context compaction ${divider.dataset.failed ? 'failed' : outcome}`;
  }

  /** `running`: the host's routing message for a turn still in progress. Its reply
   * so far stays open, and the stream picks up where it is. */
  function restoreChat(chat, running = null, synced = false) {
    if (!synced && tailGlide) {
      cancelAnimationFrame(tailGlide);
      tailGlide = 0;
    }
    const previousTop = transcriptEl.scrollTop, follow = stickToEnd;
    if (transcriptScrollFrame) cancelAnimationFrame(transcriptScrollFrame);
    transcriptScrollFrame = 0;
    const lastLimit = (chat.messages || []).findLastIndex(message => message.role === 'assistant' && isLimitNotice(message.text));
    continueSentAfterLimit = lastLimit >= 0 && chat.messages.slice(lastLimit + 1).some(message => message.role === 'user' && /^\s*continue\s*[.!]?\s*$/i.test(message.text));
    currentChatId = chat.id;
    if (chat.modelId && !synced) selectModel(chat.modelId, { notifyExtension: false });
    try { vscode.setState({ ...(vscode.getState() || {}), chatId: chat.id }); } catch {} // reopened here after a restart
    turnRoutedAgent = null; // the restored transcript's own last reply says who answered here
    isCompacting = Boolean(running?.compact);
    if (activeCompactDivider) compactVisibility.unobserve(activeCompactDivider);
    activeCompactDivider = null;
    renderContextGauge(chat.context);
    renderChatCost(chat.apiCostUsd);
    clearEmptyState();
    transcriptEl.replaceChildren();
    currentAssistantBubble = null;
    turnBubbles = [];
    const messages = chat.messages || [];
    historyStart = chat.historyStart || 0;
    historyUserStart = chat.historyUserStart || 0;
    loadingHistory = false;
    historyRequest++;
    settleFindLoad(false);
    pendingAssistantBodies.clear();
    toolCards.clear(); pendingCards.clear(); openToolCard = null;
    for (const key of [...liveImageGens.keys()]) removeImageGen(key);
    if (imageGenTick) { clearInterval(imageGenTick); imageGenTick = null; }
    currentTurnEl = null;
    const { anchor, flush } = renderStoredMessages(messages, running, chat.historyUserStart || 0, chat.historyStart || 0);
    const latest = messages.findLastIndex((entry) => entry.role === 'assistant' && !entry.compact);
    if (!running && messages[latest]?.undo?.count && !messages[latest].undone && !messages.slice(latest).some((entry) => entry.role === 'user' && !entry.compact)) offerUndo(messages[latest].undo.count);
    if (!synced) {
      scheduleChoice = null; // a new chat starts from its own model's usage, not the last chat's clock pick
      scheduleTimer.clear();
      refreshScheduleDefault();
    }
    if (running) {
      turnAnchor = anchor;
      turnStartedAt = running.startedAt || Date.now();
      turnModelLabel = running.modelLabel || null;
      turnRoleName = running.roleName || null;
      pendingEl.dataset.agent = running.agentId || '';
      if (currentTurnEl) currentTurnEl.dataset.agent = running.agentId || '';
      turnRoutedAgent = running.agentId || null;
      if (!running.compact && currentTurnEl?.isConnected && running.agentId) ensureTurnRole(running.agentId, running.modelLabel, running.roleName);
    } else {
      flush();
      turnAnchor = null;
      const lastMessage = messages.findLast((message) => message.role !== 'tool');
      if (lastMessage?.role === 'assistant' && isLimitNotice(lastMessage.text) && (limitActive(lastMessage.text, lastMessage.at) ?? !hasHeadroom(lastMessage.agent))) {
        turnRoutedAgent = lastMessage.agent || null;
        offerContinueAtReset([...transcriptEl.querySelectorAll('.msg-assistant')].pop());
      }
    }
    if (!transcriptEl.childElementCount) transcriptEl.append(emptyState());
    if (Number.isSafeInteger(chat.historyEnd)) measureHistoryPage([...transcriptEl.children]);
    lastScrollTop = transcriptEl.scrollTop;
    if (!synced || follow) scrollTranscriptToEnd(true);
    else {
      if (transcriptScrollFrame) cancelAnimationFrame(transcriptScrollFrame);
      transcriptScrollFrame = 0;
      stickToEnd = false; transcriptEl.scrollTop = previousTop;
    }
  }

  function renderStoredMessages(messages, running = null, userStart = 0, firstIndex = 0) {
    nextUserIndex = userStart;
    const live = running ? messages.findLastIndex((message) => message.role === 'assistant') : -1;
    // Each stored turn collapses the same way a live one does; its duration is
    // the gap between the user message's and the reply's timestamps.
    let anchor = null;
    let startedAt = null;
    let endedAt = null;
    const flush = () => { if (anchor) { settleTransientMarkers(anchor.closest('.turn')); collapseTurn(anchor, startedAt && endedAt ? Date.parse(endedAt) - Date.parse(startedAt) : null); } anchor = null; };
    const storedTool = (message, at) => {
      if (message.event?.type === 'question_required' && message.event.deferred) return appendQuestionCard(message.event);
      if (message.event?.type === 'provider_notice') return appendNotice(message.event.text, message.event);
      const isTodo = toolKind(message.event?.name) === 'todo';
      if (isTodo && currentTurnEl) {
        for (const prev of currentTurnEl.querySelectorAll(':scope > .tool-todo[open]')) prev.open = false;
      }
      const lazyLength = message.event?.diffTruncated || message.event?.outputTruncated;
      const output = {
        text: message.event?.output || '',
        ...(typeof message.event?.diffAdded === 'number' ? { added: message.event.diffAdded, removed: message.event.diffRemoved || 0 } : {}),
        ...(lazyLength ? { lazy: { index: firstIndex + at, toolId: message.event.toolId, length: lazyLength, ...(message.event?.diffTruncated ? { diff: true } : {}) } } : {}),
      };
      const card = appendToolCard({ name: message.event?.name, command: message.event?.command || message.event?.file, intent: message.event?.summary, output, toolId: message.event?.toolId, done: message.done !== false || !running || message.interrupted, cancelled: message.interrupted, error: message.error, diff: message.event?.diff, startedAt: message.startedAt ?? message.event?.startedAt ?? (message.done === false && running ? (running.startedAt || Date.parse(startedAt)) : undefined), durationMs: message.durationMs ?? message.event?.durationMs });
      if (isTodo && card) { card.open = true; ensureToolView(card); }
      if (message.event?.livePreview?.url) renderLivePreviewCard(message.event.livePreview, card);
      return card;
    };
    const placed = new Set();
    let hiddenCompactTurn = false;
    restoringHistory = true;
    messages.forEach((message, index) => {
      if (message.role === 'user') {
        flush();
        hiddenCompactTurn = Boolean(message.compact);
        if (hiddenCompactTurn) {
          nextUserIndex++;
          const reply = messages.slice(index + 1).find((entry) => entry.role === 'assistant');
          const active = Boolean(running?.compact) && messages.findLastIndex((entry) => entry.role === 'user') === index;
          const outcome = reply?.interrupted ? 'interrupted' : /^(Claude|Gemini|Codex) error:/i.test(reply?.text || '') ? 'failed' : 'complete';
          appendCompactDivider(message.auto, active, outcome);
          if (active) { currentTurnEl = null; currentAssistantBubble = null; }
          return;
        }
        appendUserMessage(message.text || '', message.at || null, message.files, { scheduled: message.scheduled, clientTurnId: message.clientTurnId, background: isBackgroundPrompt(message), contextHandoff: message.contextHandoff, reaction: message.reaction, autoSkill: message.autoSkill });
        anchor = currentTurnEl.firstElementChild; startedAt = message.at; endedAt = null;
      }
      else if (hiddenCompactTurn) return;
      else if (message.role === 'assistant') {
        if (message.agent) ensureTurnRole(message.agent, message.modelLabel, message.roleName);
        for (const record of message.contextResets || []) appendContextReset(record);
        // The tools that follow a reply record where in its text they ran, so
        // text and steps come back in the order they happened (older chats: tools last).
        const text = message.text || '';
        let from = 0;
        for (let next = index + 1; messages[next]?.role === 'tool' && Number.isFinite(messages[next].offset); next++) {
          appendAssistantDelta(text.slice(from, messages[next].offset), message.agent, message.modelLabel, message.roleName);
          storedTool(messages[next], next);
          placed.add(next);
          from = messages[next].offset;
        }
        appendAssistantDelta(text.slice(from), message.agent, message.modelLabel, message.roleName);
        if (index === live) return;
        if (message.interrupted) appendInterruptedPill(message.interruptionReason);
        endAssistantTurn(message.at || null);
        if (message.combinedOutcome?.items?.length && lastEndedAssistantBubble) appendCombinedOutcomeBar(lastEndedAssistantBubble, message.combinedOutcome);
        endedAt = message.at;
      }
      else if (message.role === 'tool' && !placed.has(index)) storedTool(message, index);
    });
    restoringHistory = false;
    return { anchor, flush };
  }

  // Keep two screens of history ahead of the reader, with only one page in flight.
  const historyLookahead = () => Math.min(2400, Math.max(900, transcriptEl.clientHeight * 2));
  function loadEarlierHistory(fromScroll = false) {
    if (!historyStart || loadingHistory || restoringHistory || transcriptScrollFrame || transcriptEl.scrollTop > historyLookahead()) return;
    // Opening a chat stays at its recent tail. Only underfilled viewports load another page automatically.
    if (stickToEnd && !fromScroll && transcriptEl.scrollHeight > transcriptEl.clientHeight + 1) return;
    if (fromScroll) stickToEnd = false;
    loadingHistory = true;
    vscode.postMessage({ type: 'requestChatHistory', chatId: currentChatId, before: historyStart, requestId: ++historyRequest });
  }

  // Find in chat (media/chat-find.js). A match in history the window has not loaded fetches a small window around its turn,
  // leaving any skipped stretch as a lazy .history-gap button so jumping around a huge chat never bloats the DOM.
  let findLoad = null;
  const settleFindLoad = (loaded) => { const done = findLoad; findLoad = null; done?.(loaded); };
  function createHistoryGap(start, end, userStart, userEnd) {
    const count = Math.max(1, userEnd - userStart);
    const label = `Show ${count} skipped ${count === 1 ? 'turn' : 'turns'}`;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'history-gap';
    btn.dataset.start = String(start);
    btn.dataset.end = String(end);
    btn.dataset.userStart = String(userStart);
    btn.dataset.userEnd = String(userEnd);
    btn.setAttribute('aria-label', label);
    btn.innerHTML = `<span>${label}</span>`;
    btn.addEventListener('click', () => loadGap(btn, 'down'));
    return btn;
  }
  function findUnloadedRegion(turn) {
    if (historyStart > 0 && turn < historyUserStart) return { after: 0, before: historyStart };
    for (const gap of transcriptEl.querySelectorAll('.history-gap')) {
      const userStart = Number(gap.dataset.userStart);
      const userEnd = Number(gap.dataset.userEnd);
      if (turn >= userStart && turn < userEnd) return { after: Number(gap.dataset.start), before: Number(gap.dataset.end) };
    }
    return null;
  }
  function loadGap(gap, direction = 'down') {
    if (!gap?.isConnected || loadingHistory || restoringHistory || transcriptScrollFrame || !currentChatId) return;
    loadingHistory = true;
    gap.disabled = true;
    vscode.postMessage({ type: 'requestChatHistory', chatId: currentChatId, after: Number(gap.dataset.start), before: Number(gap.dataset.end), direction, requestId: ++historyRequest });
  }
  function loadVisibleGaps(scrollingUp) {
    if (loadingHistory || restoringHistory || transcriptScrollFrame || !currentChatId) return;
    const gaps = transcriptEl.querySelectorAll('.history-gap');
    if (!gaps.length) return;
    const box = transcriptEl.getBoundingClientRect();
    const ahead = historyLookahead();
    for (const gap of gaps) {
      const rect = gap.getBoundingClientRect();
      if (rect.bottom >= box.top - ahead && rect.top <= box.bottom + ahead) {
        loadGap(gap, scrollingUp ? 'up' : 'down');
        break;
      }
    }
  }
  function loadHistoryFrom(turn) {
    const region = findUnloadedRegion(turn);
    if (!region || !currentChatId) return Promise.resolve(false);
    settleFindLoad(false);
    return new Promise((resolve) => {
      const timer = setTimeout(() => { if (findLoad === settle) { loadingHistory = false; settleFindLoad(false); } }, 8000);
      const settle = (loaded) => { clearTimeout(timer); resolve(loaded); };
      findLoad = settle;
      stickToEnd = false;
      loadingHistory = true;
      vscode.postMessage({ type: 'requestChatHistory', chatId: currentChatId, after: region.after, before: region.before, fromTurn: turn, requestId: ++historyRequest });
    });
  }
  const chatFind = window.createChatFind?.({
    transcript: transcriptEl,
    post: (message) => vscode.postMessage({ ...message, chatId: currentChatId }),
    releaseStick: () => { stickToEnd = false; },
    loadFromTurn: loadHistoryFrom,
    toolRecord: (card) => lazyToolOutputs.get(card)?.index,
    toolSource: (card) => toolRawOutput.get(card),
    revealElement: (element) => {
      const image = element?.closest('.chat-image-card[hidden]');
      const more = image?.closest('.msg-assistant')?.querySelector('.chat-image-gallery .chat-image-more');
      if (more) expandChatImageOverflow(more);
    },
  });
  document.getElementById('findBtn')?.addEventListener('click', () => chatFind?.open());

  // Renders stored records away from the live tail and hands them back as a fragment: the tail's nodes, handlers and renderer
  // state stay as they were. A marker, not the last element, says where the new nodes begin, so an empty transcript works too.
  function renderHistoryFragment(records, userStart, start) {
    const mark = document.createComment('history');
    transcriptEl.append(mark);
    const saved = { currentTurnEl, currentAssistantBubble, turnBubbles, turnAnchor, turnStartedAt, nextUserIndex, turnRoutedAgent, limitHitThisTurn };
    const cards = new Map(toolCards);
    currentTurnEl = null; currentAssistantBubble = null; turnBubbles = []; turnRoutedAgent = null;
    try {
      const { flush } = renderStoredMessages(records, null, userStart, start);
      flush();
      const fragment = document.createDocumentFragment();
      while (mark.nextSibling) fragment.append(mark.nextSibling);
      return fragment;
    } finally {
      mark.remove();
      ({ currentTurnEl, currentAssistantBubble, turnBubbles, turnAnchor, turnStartedAt, nextUserIndex, turnRoutedAgent, limitHitThisTurn } = saved);
      for (const [id, card] of cards) toolCards.set(id, card);
      restoringHistory = false;
    }
  }

  function measureHistoryPage(elements) {
    const turns = elements.filter(el => el.classList.contains('turn') && el !== transcriptEl.lastElementChild);
    if (!turns.length) return;
    // Measure the new page together so first-time scrolling doesn't swap 360px estimates
    // for the actual heights mid-gesture. Restore Chromium's offscreen skipping after it
    // commits the measured styles, so the first frame uses the same geometry as the anchor.
    for (const turn of turns) turn.classList.add('is-measuring-history');
    for (const turn of turns) {
      for (const grid of turn.querySelectorAll('.attachment-tiles')) sizeAttachmentTiles(grid);
      for (const body of turn.querySelectorAll('.msg-user-text, .quote-card-body')) {
        if (userClampTargets.has(body)) dirtyUserClamps.add(body);
      }
    }
    if (dirtyUserClamps.size) {
      cancelAnimationFrame(userClampFrame);
      settleUserClamps();
    }
    const heights = turns.map(turn => turn.getBoundingClientRect().height);
    turns.forEach((turn, index) => {
      if (heights[index] > 0) turn.style.containIntrinsicBlockSize = `auto ${heights[index]}px`;
    });
    requestAnimationFrame(() => requestAnimationFrame(() => {
      for (const turn of turns) turn.classList.remove('is-measuring-history');
    }));
  }

  function preserveHistoryPosition(anchor, insert) {
    if (!anchor) { insert(); return; }
    const top = anchor.getBoundingClientRect().top;
    // The browser also anchors on prepend. Suspend it while applying our own correction,
    // then let it handle any later image or font changes on its own.
    transcriptEl.style.overflowAnchor = 'none';
    try {
      insert();
      const shift = anchor.getBoundingClientRect().top - top;
      transcriptEl.scrollTop += shift;
    } finally { transcriptEl.style.removeProperty('overflow-anchor'); }
  }

  function prependHistory(page) {
    if (!loadingHistory || page.chatId !== currentChatId || page.requestId !== historyRequest) return;
    const rangeStart = Number.isSafeInteger(page.rangeStart) ? page.rangeStart : 0;
    const rangeEnd = Number.isSafeInteger(page.rangeEnd) ? page.rangeEnd : page.historyEnd;
    const pageUserEnd = Number.isSafeInteger(page.historyUserEnd)
      ? page.historyUserEnd
      : page.historyUserStart + (page.messages || []).filter((entry) => entry.role === 'user').length;
    const wasFindLoad = Boolean(findLoad);

    if (rangeStart === 0 && rangeEnd === historyStart) {
      const first = transcriptEl.firstElementChild;
      // The gesture can move the scrollport before its scroll event updates stickToEnd.
      const followTail = stickToEnd && isTranscriptNearBottom(2);
      stickToEnd = false;
      preserveHistoryPosition(first, () => {
        let fragment;
        try { fragment = renderHistoryFragment(page.messages, page.historyUserStart, page.historyStart); }
        finally { loadingHistory = false; }
        const gap = page.historyEnd < historyStart ? createHistoryGap(page.historyEnd, historyStart, pageUserEnd, historyUserStart) : null;
        const elements = [...fragment.children];
        if (gap) transcriptEl.insertBefore(gap, first);
        transcriptEl.insertBefore(fragment, gap || first);
        measureHistoryPage(elements);
      });
      historyStart = page.historyStart;
      historyUserStart = page.historyUserStart;
      lastScrollTop = transcriptEl.scrollTop;
      updateTranscriptFade();
      if (followTail && !wasFindLoad) scrollTranscriptToEnd(true);
      else if (!wasFindLoad) requestAnimationFrame(() => loadEarlierHistory());
      settleFindLoad(true);
      return;
    }

    const gap = [...transcriptEl.querySelectorAll('.history-gap')].find((el) => Number(el.dataset.start) === rangeStart && Number(el.dataset.end) === rangeEnd);
    if (!gap) { loadingHistory = false; settleFindLoad(false); return; }
    const afterEl = gap.nextElementSibling;
    const box = transcriptEl.getBoundingClientRect();
    const anchorBelow = !wasFindLoad && afterEl && gap.getBoundingClientRect().bottom <= box.top + box.height * 0.5;
    const gapUserStart = Number(gap.dataset.userStart);
    const gapUserEnd = Number(gap.dataset.userEnd);
    preserveHistoryPosition(anchorBelow ? afterEl : null, () => {
      let fragment;
      try { fragment = renderHistoryFragment(page.messages, page.historyUserStart, page.historyStart); }
      finally { loadingHistory = false; }
      if (page.historyStart > rangeStart) transcriptEl.insertBefore(createHistoryGap(rangeStart, page.historyStart, gapUserStart, page.historyUserStart), gap);
      const elements = [...fragment.children];
      transcriptEl.insertBefore(fragment, gap);
      measureHistoryPage(elements);
      if (page.historyEnd < rangeEnd) transcriptEl.insertBefore(createHistoryGap(page.historyEnd, rangeEnd, pageUserEnd, gapUserEnd), gap);
      gap.remove();
    });
    lastScrollTop = transcriptEl.scrollTop;
    updateTranscriptFade();
    settleFindLoad(true);
  }

  // Inline rename: the name turns into a field. Enter or clicking away saves,
  // Esc cancels, and an empty name goes back to the first message.
  function editTitle(el, current, onSave) {
    const input = document.createElement('input');
    input.className = 'title-edit';
    input.value = current;
    input.maxLength = 120;
    input.setAttribute('aria-label', 'Chat name');
    el.replaceWith(input);
    input.focus();
    input.select();
    let done = false;
    const finish = (save) => {
      if (done) return;
      done = true;
      const name = input.value.trim();
      if (save && name !== current) { el.textContent = name || el.textContent; onSave(name); }
      input.replaceWith(el);
    };
    input.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Enter') { event.preventDefault(); finish(true); }
      if (event.key === 'Escape') { event.preventDefault(); finish(false); }
    });
    input.addEventListener('click', (event) => event.stopPropagation());
    input.addEventListener('blur', () => finish(true));
  }

  // Manage Chats: a search field above the list, Active Chats first, the rest grouped by day (Today, Yesterday, ...).
  const timeOptions = () => ({ locale: TIME_PREFS.locale, hourCycle: HOUR_CYCLE });
  const chatWhen = (iso) => window.chatTime.chatTime(iso, timeOptions());
  const fullWhen = (iso) => { const date = new Date(iso); return Number.isNaN(date.getTime()) ? '' : window.chatTime.formatDate(date, TIME_PREFS.locale, clockParts({ weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })); };
  const historySearch = document.createElement('input');
  historySearch.type = 'search';
  historySearch.className = 'history-search';
  historySearch.placeholder = 'Search chats';
  historySearch.setAttribute('aria-label', 'Search chats');
  historySearch.autocomplete = 'off';
  // Beside the search field, a Filter button opens a panel: which projects and providers to show, which chats (all, active,
  // waiting for you) and how to sort. A sort other than "Last active" lists the chats flat instead of by day.
  const HISTORY_SORTS = [
    ['recent', 'Last active', (a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))],
    ['created', 'Newest', (a, b) => String(b.createdAt || b.updatedAt).localeCompare(String(a.createdAt || a.updatedAt))],
    ['oldest', 'Oldest', (a, b) => String(a.createdAt || a.updatedAt).localeCompare(String(b.createdAt || b.updatedAt))],
    ['title', 'Title A–Z', (a, b) => String(a.title || a.preview || '').localeCompare(String(b.title || b.preview || ''), undefined, { sensitivity: 'base', numeric: true })],
    ['messages', 'Most messages', (a, b) => (b.messageCount || 0) - (a.messageCount || 0)],
  ];
  const HISTORY_STATUSES = [['all', 'All'], ['active', 'Active'], ['waiting', 'Needs input']];
  const historyFilter = { projects: new Set(), models: new Set(), status: 'all', sort: 'recent' };
  const filterCount = () => historyFilter.projects.size + historyFilter.models.size + (historyFilter.status !== 'all') + (historyFilter.sort !== 'recent');
  const sessionProjectIds = (session) => { const ids = [...new Set([session.projectId, ...(session.touchedProjectIds || [])].filter(Boolean))]; return ids.length ? ids : ['']; };
  const historyTools = document.createElement('div');
  historyTools.className = 'history-tools';
  const filterBtn = document.createElement('button');
  filterBtn.type = 'button';
  filterBtn.className = 'history-filter-btn';
  filterBtn.setAttribute('aria-expanded', 'false');
  filterBtn.setAttribute('aria-controls', 'historyFilterPanel');
  filterBtn.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><path d="M2.5 4.5h11M4.5 8h7M6.5 11.5h3"/></svg><span>Filter</span><b class="history-filter-badge" hidden></b>';
  const FOLDER_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 5.2A1.7 1.7 0 0 1 3.7 3.5h2.2l1.4 1.6h5A1.7 1.7 0 0 1 14 6.8v4.5a1.7 1.7 0 0 1-1.7 1.7H3.7A1.7 1.7 0 0 1 2 11.3z"/></svg>';
  const FOLDER_PLUS_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 5.2A1.7 1.7 0 0 1 3.7 3.5h2.2l1.4 1.6h5A1.7 1.7 0 0 1 14 6.8v4.5a1.7 1.7 0 0 1-1.7 1.7H3.7A1.7 1.7 0 0 1 2 11.3z"/><path d="M8 7.1v3.4M6.3 8.8h3.4"/></svg>';
  const CHEVRON_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 4 4 4-4 4"/></svg>';
  const CHECK_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3.5 8.5 3 3 6-7"/></svg>';
  const RESTORE_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 6.5H10a3.5 3.5 0 1 1 0 7H7.5"/><path d="M6 4 3.5 6.5 6 9"/></svg>';
  const newFolderBtn = document.createElement('button');
  newFolderBtn.type = 'button';
  newFolderBtn.className = 'history-folder-add-btn';
  newFolderBtn.title = 'New folder';
  newFolderBtn.setAttribute('aria-label', 'New folder');
  newFolderBtn.setAttribute('aria-expanded', 'false');
  newFolderBtn.setAttribute('aria-controls', 'historyFolderCreator');
  newFolderBtn.innerHTML = FOLDER_PLUS_SVG;
  const trashBtn = document.createElement('button');
  trashBtn.type = 'button';
  trashBtn.id = 'historyTrashBtn';
  trashBtn.className = 'history-trash-btn';
  trashBtn.title = 'Recently Deleted';
  trashBtn.setAttribute('aria-label', 'Recently Deleted');
  trashBtn.setAttribute('aria-pressed', 'false');
  trashBtn.innerHTML = `${TRASH_SVG}<b class="history-trash-badge" hidden></b>`;
  const filterPanel = document.createElement('div');
  filterPanel.className = 'history-filter-panel';
  filterPanel.id = 'historyFilterPanel';
  filterPanel.hidden = true;
  const folderCreator = document.createElement('form');
  folderCreator.className = 'history-folder-creator';
  folderCreator.id = 'historyFolderCreator';
  folderCreator.hidden = true;
  historyTools.append(historySearch, filterBtn, newFolderBtn, trashBtn);
  historyModal.body.before(historyTools, filterPanel, folderCreator);
  let historySessions = [];
  let historyDeletedSessions = [];
  let historyFolders = [];
  let historyViewTrash = false;
  let chatFoldersEnabled = window.CHAT_FOLDERS_ENABLED !== false;
  const expandedManageFolders = new Set();
  let editingFolderChatsId = null;
  let activeFolderMenu = null;
  const reusableHistoryCards = new Map();
  let draggedChatId = null;
  function closeFolderMenu() {
    if (!activeFolderMenu) return;
    activeFolderMenu.menu.remove();
    activeFolderMenu.trigger?.setAttribute('aria-expanded', 'false');
    activeFolderMenu = null;
  }
  function closeFolderCreator() {
    if (folderCreator.hidden) return;
    folderCreator.hidden = true;
    folderCreator.replaceChildren();
    newFolderBtn.setAttribute('aria-expanded', 'false');
  }
  document.addEventListener('pointerdown', (event) => {
    if (activeFolderMenu && !activeFolderMenu.menu.contains(event.target) && !activeFolderMenu.trigger.contains(event.target)) closeFolderMenu();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && activeFolderMenu) {
      const trigger = activeFolderMenu.trigger;
      closeFolderMenu();
      trigger?.focus();
    }
  });
  function openFolderCreator() {
    if (!chatFoldersEnabled) return;
    if (!folderCreator.hidden) { closeFolderCreator(); return; }
    filterPanel.hidden = true;
    filterBtn.setAttribute('aria-expanded', 'false');
    closeFolderMenu();
    const picked = new Set();
    const row = document.createElement('div');
    row.className = 'history-folder-creator-row';
    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.className = 'cs-field history-folder-name-input';
    nameInput.placeholder = 'Folder name…';
    nameInput.maxLength = 60;
    nameInput.setAttribute('aria-label', 'Folder name');
    const createBtn = document.createElement('button');
    createBtn.type = 'submit';
    createBtn.className = 'cs-btn is-primary history-folder-submit';
    createBtn.textContent = 'Create';
    createBtn.disabled = true;
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'cs-btn is-quiet';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', () => { closeFolderCreator(); newFolderBtn.focus(); });
    nameInput.addEventListener('input', () => { createBtn.disabled = !nameInput.value.trim(); });
    nameInput.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') { event.preventDefault(); closeFolderCreator(); newFolderBtn.focus(); }
    });
    row.append(nameInput, createBtn, cancelBtn);
    folderCreator.replaceChildren(row);
    if (historySessions.length) {
      const folderByChat = new Map();
      for (const folder of historyFolders) for (const id of folder.chatIds || []) folderByChat.set(id, folder.name);
      const pickWrap = document.createElement('div');
      pickWrap.className = 'history-folder-pick-wrap';
      const pickLabel = document.createElement('span');
      pickLabel.className = 'history-filter-label';
      pickLabel.textContent = 'Bundle chats (optional)';
      const pickList = document.createElement('div');
      pickList.className = 'history-folder-pick-list';
      for (const session of historySessions.slice(0, 40)) {
        const option = document.createElement('label');
        option.className = 'history-folder-pick-row';
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.value = session.id;
        box.addEventListener('change', () => { if (box.checked) picked.add(session.id); else picked.delete(session.id); });
        const title = document.createElement('span');
        title.className = 'history-folder-pick-title';
        title.textContent = session.title || session.preview || 'New chat';
        option.append(box, title);
        const existingFolder = folderByChat.get(session.id);
        if (existingFolder) {
          const tag = document.createElement('span');
          tag.className = 'history-folder-pick-tag';
          tag.textContent = existingFolder;
          option.append(tag);
        }
        pickList.append(option);
      }
      pickWrap.append(pickLabel, pickList);
      folderCreator.append(pickWrap);
    }
    folderCreator.onsubmit = (event) => {
      event.preventDefault();
      const name = nameInput.value.trim();
      if (!name) return;
      vscode.postMessage({ type: 'createChatFolder', name, chatIds: [...picked] });
      closeFolderCreator();
    };
    folderCreator.hidden = false;
    newFolderBtn.setAttribute('aria-expanded', 'true');
    nameInput.focus();
  }
  newFolderBtn.addEventListener('click', openFolderCreator);
  trashBtn.addEventListener('click', () => {
    historyViewTrash = !historyViewTrash;
    trashBtn.setAttribute('aria-pressed', String(historyViewTrash));
    if (historyViewTrash) {
      filterPanel.hidden = true;
      filterBtn.setAttribute('aria-expanded', 'false');
      closeFolderCreator();
      closeFolderMenu();
    }
    historySearch.placeholder = historyViewTrash ? 'Search recently deleted' : 'Search chats';
    requestHistorySearch({ immediate: true });
    renderHistory(historySessions, historyFolders, historyDeletedSessions);
  });
  let historySearchReqId = 0;
  let historySearchTimer = null;
  let historySearchMatches = null;
  let historySearchResolvedQuery = '';
  let activeHistoryQuery = '';
  let activeHistoryHostResults = false;

  function normalizeHistorySearchQuery(value) {
    return String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
  }

  function escapeHistoryRegex(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function buildHistoryHighlightRegex(query) {
    const clean = normalizeHistorySearchQuery(query);
    if (!clean) return null;
    const parts = clean.split(' ').filter(Boolean).map(escapeHistoryRegex);
    if (!parts.length) return null;
    return new RegExp(parts.join('\\s+'), 'gi');
  }

  function renderHighlightedText(container, text, query) {
    const raw = String(text || '');
    const re = buildHistoryHighlightRegex(query);
    if (!re || !raw) { container.textContent = raw; return; }
    container.replaceChildren();
    let last = 0;
    for (const match of raw.matchAll(re)) {
      if (!match[0]) continue;
      if (match.index > last) container.append(document.createTextNode(raw.slice(last, match.index)));
      const mark = document.createElement('mark');
      mark.className = 'history-search-hit';
      mark.textContent = match[0];
      container.append(mark);
      last = match.index + match[0].length;
    }
    if (last < raw.length) container.append(document.createTextNode(raw.slice(last)));
  }

  function extractLocalSnippet(text, query, maxLen = 190, lead = 48) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean || clean.length <= maxLen) return clean;
    const re = buildHistoryHighlightRegex(query);
    const hit = re ? re.exec(clean) : null;
    if (!hit) return clean.slice(0, maxLen).trimEnd() + '…';
    let start = Math.max(0, hit.index - lead);
    if (start > 0) {
      const space = clean.indexOf(' ', start);
      if (space !== -1 && space < hit.index) start = space + 1;
    }
    let end = Math.min(clean.length, start + maxLen);
    if (end < clean.length) {
      const minEnd = Math.min(clean.length, hit.index + hit[0].length);
      const space = clean.lastIndexOf(' ', end);
      if (space >= minEnd) end = space;
    }
    return `${start > 0 ? '…' : ''}${clean.slice(start, end).trim()}${end < clean.length ? '…' : ''}`;
  }

  function requestHistorySearch({ immediate = false } = {}) {
    clearTimeout(historySearchTimer);
    historySearchTimer = null;
    const raw = historySearch.value.trim();
    const norm = normalizeHistorySearchQuery(raw);
    if (!norm || historyViewTrash) {
      historySearchMatches = null;
      historySearchResolvedQuery = '';
      if (!norm) {
        historySearchReqId++;
        vscode.postMessage({ type: 'searchHistory', query: '', requestId: historySearchReqId });
      }
      return;
    }
    const reqId = ++historySearchReqId;
    const dispatch = () => vscode.postMessage({ type: 'searchHistory', query: raw, requestId: reqId });
    if (immediate) dispatch();
    else historySearchTimer = setTimeout(dispatch, 90);
  }

  historySearch.addEventListener('input', () => {
    requestHistorySearch();
    renderHistory(historySessions);
  });
  filterBtn.addEventListener('click', () => {
    closeFolderCreator();
    filterPanel.hidden = !filterPanel.hidden;
    filterBtn.setAttribute('aria-expanded', String(!filterPanel.hidden));
    if (!filterPanel.hidden) renderFilterPanel();
  });
  function renderFilterPanel() {
    const badge = filterBtn.querySelector('.history-filter-badge');
    badge.hidden = !filterCount();
    badge.textContent = String(filterCount());
    filterBtn.classList.toggle('is-filtered', filterCount() > 0);
    if (filterPanel.hidden) return;
    const row = (label, chips) => {
      const section = document.createElement('div');
      section.className = 'history-filter-row';
      const heading = document.createElement('span');
      heading.className = 'history-filter-label';
      heading.textContent = label;
      const group = document.createElement('div');
      group.className = 'history-filter-chips';
      group.append(...chips);
      section.append(heading, group);
      return section;
    };
    const chip = (text, pressed, onClick, lead) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'history-chip';
      btn.setAttribute('aria-pressed', String(pressed));
      if (lead) btn.append(lead);
      btn.append(Object.assign(document.createElement('span'), { textContent: text }));
      btn.addEventListener('click', () => { onClick(); renderFilterPanel(); renderHistory(historySessions); });
      return btn;
    };
    const toggle = (set, key) => () => { if (!set.delete(key)) set.add(key); };
    const counts = new Map();
    for (const session of historySessions) for (const id of sessionProjectIds(session)) counts.set(id, (counts.get(id) || 0) + 1);
    const projectChips = railProjects.filter((project) => counts.has(project.id)).map((project) => {
      const icon = document.createElement('span');
      icon.className = 'history-project-icon'; icon.style.setProperty('--hue', projectHue(project.id));
      icon.append(projectMark(project));
      return chip(`${project.name} · ${counts.get(project.id)}`, historyFilter.projects.has(project.id), toggle(historyFilter.projects, project.id), icon);
    });
    if (counts.has('')) projectChips.push(chip(`No project · ${counts.get('')}`, historyFilter.projects.has(''), toggle(historyFilter.projects, '')));
    const models = [...new Set(historySessions.flatMap((session) => session.models || []))];
    const modelChips = models.map((model) => {
      const mark = document.createElement('span');
      mark.className = 'agent-mark'; mark.innerHTML = (window.AGENT_ICONS && window.AGENT_ICONS[model]) || '';
      return chip(MODEL_LABELS[model] || model, historyFilter.models.has(model), toggle(historyFilter.models, model), mark);
    });
    const rows = [];
    if (projectChips.length) rows.push(row('Project', projectChips));
    if (modelChips.length) rows.push(row('Provider', modelChips));
    rows.push(row('Show', HISTORY_STATUSES.map(([key, label]) => chip(label, historyFilter.status === key, () => { historyFilter.status = key; }))));
    rows.push(row('Sort by', HISTORY_SORTS.map(([key, label]) => chip(label, historyFilter.sort === key, () => { historyFilter.sort = key; }))));
    const reset = document.createElement('button');
    reset.type = 'button';
    reset.className = 'history-filter-reset';
    reset.textContent = 'Reset';
    reset.hidden = !filterCount();
    reset.addEventListener('click', () => { Object.assign(historyFilter, { status: 'all', sort: 'recent' }); historyFilter.projects.clear(); historyFilter.models.clear(); renderFilterPanel(); renderHistory(historySessions); });
    const focusAt = [...filterPanel.querySelectorAll('button')].indexOf(document.activeElement);
    filterPanel.replaceChildren(...rows, reset);
    if (focusAt >= 0) filterPanel.querySelectorAll('button')[focusAt]?.focus({ preventScroll: true });
  }
  // "5 minutes ago" ages while the list is open.
  setInterval(() => {
    if (historyModal.el.hidden || document.hidden) return;
    historyModal.body.querySelectorAll('.history-when[data-at]').forEach((label) => { const text = chatWhen(label.dataset.at); if (label.textContent !== text) label.textContent = text; });
  }, 30000);

  function formatDaysLeft(expiresAt) {
    const ms = Date.parse(expiresAt || '') - Date.now();
    if (!Number.isFinite(ms) || ms <= 0) return 'Expiring soon';
    const hours = Math.ceil(ms / 3600000);
    if (hours < 24) return hours <= 1 ? '< 1 hour left' : `${hours} hours left`;
    const days = Math.ceil(ms / 86400000);
    return days === 1 ? '1 day left' : `${days} days left`;
  }

  function buildDeletedHistoryCard(session) {
    const card = document.createElement('div');
    card.className = 'history-card is-deleted';
    card.dataset.id = session.id;
    const head = document.createElement('div');
    head.className = 'queue-card-head';
    const titleEl = document.createElement('span');
    titleEl.className = 'history-title';
    titleEl.textContent = session.title || session.preview || 'New chat';
    const expiry = document.createElement('span');
    expiry.className = 'history-expiry';
    expiry.textContent = formatDaysLeft(session.expiresAt);
    const actions = document.createElement('div');
    actions.className = 'history-actions';
    const restoreBtn = document.createElement('button');
    restoreBtn.type = 'button';
    restoreBtn.className = 'history-restore-btn';
    restoreBtn.innerHTML = `${RESTORE_SVG}<span>Restore</span>`;
    restoreBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      vscode.postMessage({ type: 'restoreDeletedChat', id: session.id });
      showToast(`Restored “${session.title || session.preview || 'New chat'}”.`);
    });
    const purgeBtn = document.createElement('button');
    purgeBtn.type = 'button';
    purgeBtn.className = 'history-icon-btn is-danger';
    purgeBtn.innerHTML = CHAT_ICONS.delete;
    purgeBtn.title = 'Delete forever';
    purgeBtn.setAttribute('aria-label', 'Delete forever');
    purgeBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      const chatTitle = session.title || session.preview || 'New chat';
      void showConfirmDialog({
        title: 'Delete chat permanently?',
        body: `“${chatTitle}” will be permanently deleted and cannot be recovered.`,
        confirmText: 'Delete forever',
        danger: true,
      }).then((ok) => {
        if (ok) vscode.postMessage({ type: 'purgeDeletedChat', id: session.id });
      });
    });
    actions.append(restoreBtn, purgeBtn);
    head.append(titleEl, expiry, actions);

    const meta = document.createElement('div');
    meta.className = 'history-meta';
    const projectNames = session.projectNames?.length ? session.projectNames : [session.projectName].filter(Boolean);
    const projectIcons = [...new Set([...(session.touchedProjectIds || []), session.projectId])].map((id) => railProjects.find((item) => item.id === id)).filter(Boolean).slice(0, 3);
    if (projectIcons.length) {
      const icons = document.createElement('span');
      icons.className = 'history-project-icons';
      icons.setAttribute('aria-hidden', 'true');
      for (const item of projectIcons) {
        const icon = document.createElement('span');
        icon.className = 'history-project-icon';
        icon.style.setProperty('--hue', projectHue(item.id));
        icon.append(projectMark(item));
        icons.append(icon);
      }
      meta.append(icons);
    }
    if (projectNames.length) {
      const project = document.createElement('span');
      project.className = 'history-projects';
      project.textContent = projectNames.join(', ');
      project.title = projectNames.join('\n');
      meta.append(project);
    }
    const when = document.createElement('time');
    when.className = 'history-when';
    when.dateTime = session.deletedAt || '';
    when.textContent = `Deleted ${chatWhen(session.deletedAt)}`;
    when.title = fullWhen(session.deletedAt);
    const count = document.createElement('span');
    count.className = 'history-count';
    count.textContent = `${session.messageCount || 0} message${session.messageCount === 1 ? '' : 's'}`;
    meta.append(when, count);

    const preview = document.createElement('div');
    preview.className = 'queue-prompt history-preview';
    if (session.lastMessage && session.lastMessage.text) {
      const sender = document.createElement('span');
      sender.className = 'history-preview-sender';
      const senderName = session.lastMessage.role === 'user'
        ? 'You'
        : (session.lastMessage.agent ? (session.lastMessage.agent.charAt(0).toUpperCase() + session.lastMessage.agent.slice(1)) : 'AI');
      sender.textContent = `${senderName}: `;
      const text = document.createElement('span');
      text.className = 'history-preview-text';
      const localMatch = activeHistoryQuery && buildHistoryHighlightRegex(activeHistoryQuery)?.test(session.lastMessage.text);
      if (localMatch) {
        preview.classList.add('is-search-match');
        renderHighlightedText(text, extractLocalSnippet(session.lastMessage.text, activeHistoryQuery), activeHistoryQuery);
      } else {
        text.textContent = session.lastMessage.text;
      }
      preview.append(sender, text);
    } else {
      preview.textContent = 'No messages yet';
    }
    card.append(head, meta, preview);
    window.shapeBubbleCard?.(card);
    return card;
  }

  function renderHistory(sessions, folders = historyFolders, deletedSessions = historyDeletedSessions) {
    historySessions = sessions || [];
    historyFolders = Array.isArray(folders) ? folders : [];
    historyDeletedSessions = Array.isArray(deletedSessions) ? deletedSessions : [];
    const trashBadge = trashBtn.querySelector('.history-trash-badge');
    const deletedCount = historyDeletedSessions.length;
    trashBadge.hidden = !deletedCount;
    trashBadge.textContent = String(deletedCount);
    trashBtn.title = deletedCount ? `Recently Deleted (${deletedCount})` : 'Recently Deleted';
    trashBtn.setAttribute('aria-label', trashBtn.title);
    const activeFolders = chatFoldersEnabled ? historyFolders : [];
    const all = historySessions;
    const working = all.filter((session) => session.state).length;
    historyBtn.title = working ? `${working} chat${working === 1 ? '' : 's'} running` : 'Manage chats';
    filterBtn.hidden = historyViewTrash;
    newFolderBtn.hidden = !chatFoldersEnabled || historyViewTrash;
    if (!chatFoldersEnabled) { closeFolderCreator(); closeFolderMenu(); editingFolderChatsId = null; }
    if (historyModal.el.hidden || document.hidden || historyModal.body.querySelector('input.title-edit')) return;
    closeFolderMenu();
    const query = normalizeHistorySearchQuery(historySearch.value);
    activeHistoryQuery = query;
    activeHistoryHostResults = Boolean(query) && historySearchMatches !== null && historySearchResolvedQuery === query;
    const matches = fields => fields.some(field => String(field || '').toLowerCase().replace(/\s+/g, ' ').includes(query));
    historyTools.hidden = !all.length && !deletedCount;

    if (historyViewTrash) {
      filterPanel.hidden = true;
      closeFolderCreator();
      const filtered = historyDeletedSessions.filter((session) => !query || matches([session.title, session.projectName, ...(session.projectNames || []), session.preview, session.lastMessage?.text]));
      historyModal.count.textContent = query ? `${filtered.length} of ${deletedCount} deleted` : `${deletedCount} deleted`;
      historyModal.body.replaceChildren();
      const banner = document.createElement('div');
      banner.className = 'history-trash-banner';
      banner.append(Object.assign(document.createElement('span'), { textContent: 'Deleted chats stay here for 7 days before permanent removal.' }));
      if (deletedCount) {
        const emptyBtn = document.createElement('button');
        emptyBtn.type = 'button';
        emptyBtn.className = 'history-trash-empty-btn';
        emptyBtn.textContent = 'Empty Trash';
        emptyBtn.addEventListener('click', () => {
          void showConfirmDialog({
            title: 'Empty Recently Deleted?',
            body: `Permanently delete ${deletedCount} recoverable chat${deletedCount === 1 ? '' : 's'}? This cannot be undone.`,
            confirmText: 'Empty Trash',
            danger: true,
          }).then((ok) => {
            if (ok) vscode.postMessage({ type: 'emptyDeletedChats' });
          });
        });
        banner.append(emptyBtn);
      }
      historyModal.body.append(banner);
      if (!filtered.length) {
        const empty = document.createElement('p');
        empty.className = 'fs-modal-empty';
        empty.textContent = !deletedCount ? 'No recently deleted chats.' : `No deleted chats match “${historySearch.value.trim()}”.`;
        historyModal.body.append(empty);
        return;
      }
      const wrap = document.createElement('div');
      wrap.className = 'queue-list';
      for (const session of filtered) wrap.append(buildDeletedHistoryCard(session));
      historyModal.body.append(wrap);
      return;
    }

    const { projects, models, status, sort } = historyFilter;
    // Dates search too: "yesterday", "oct 29", "october", "29.10." all find the chats last active then.
    const dateText = (session) => [chatWhen(session.updatedAt), window.chatTime.chatDayGroup(session.updatedAt, timeOptions()), fullWhen(session.updatedAt), window.chatTime.formatDate(new Date(session.updatedAt), TIME_PREFS.locale, { year: 'numeric', month: 'numeric', day: 'numeric' })];
    const matchesFilters = (session) => (!projects.size || sessionProjectIds(session).some((id) => projects.has(id)))
      && (!models.size || (session.models || []).some((model) => models.has(model)))
      && (status === 'all' || (status === 'active' ? session.active : session.state === 'waiting'));
    const matchesQuery = (session) => {
      if (!query) return true;
      if (activeHistoryHostResults) {
        return historySearchMatches.has(session.id)
          || matches([session.title, ...(session.branchTitles || []), session.preview])
          || matches(dateText(session));
      }
      return matches([session.title, ...(session.branchTitles || []), session.preview, session.lastMessage?.text]) || matches(dateText(session));
    };
    const list = all.filter((session) => matchesQuery(session) && matchesFilters(session));
    if (sort !== 'recent') list.sort(HISTORY_SORTS.find(([key]) => key === sort)[2]);
    const narrowed = Boolean(query) || projects.size > 0 || models.size > 0 || status !== 'all';
    const hasNonQueryFilter = projects.size > 0 || models.size > 0 || status !== 'all';
    historyModal.count.textContent = narrowed ? `${list.length} of ${all.length}` : String(all.length);
    if (!all.length) { filterPanel.hidden = true; closeFolderCreator(); }
    renderFilterPanel();
    const scrolled = historyModal.body.scrollTop; // a live refresh keeps your place
    const focused = document.activeElement;
    // Keep filtered-out cards only while the dialog is open, so clearing a search does not rebuild the whole list.
    const known = new Set(all.map(session => session.id));
    for (const id of reusableHistoryCards.keys()) if (!known.has(id)) reusableHistoryCards.delete(id);
    for (const card of historyModal.body.querySelectorAll('.history-card')) reusableHistoryCards.set(card.dataset.id, card);
    historyModal.body.replaceChildren();

    const sessionById = new Map(all.map(session => [session.id, session]));
    const folderOfChat = new Map();
    for (const folder of activeFolders) {
      for (const id of folder.chatIds || []) if (sessionById.has(id) && !folderOfChat.has(id)) folderOfChat.set(id, folder);
    }
    if (editingFolderChatsId && !activeFolders.some(folder => folder.id === editingFolderChatsId)) editingFolderChatsId = null;

    // Resolve each folder's visible member chats and derived activity timestamp.
    const sortFn = sort !== 'recent' ? HISTORY_SORTS.find(([key]) => key === sort)[2] : null;
    const folderEntries = [];
    for (const folder of activeFolders) {
      const allMembers = (folder.chatIds || []).map(id => sessionById.get(id)).filter(Boolean);
      const nameMatches = Boolean(query) && folder.name.toLowerCase().includes(query);
      const visibleMembers = allMembers.filter(session => matchesFilters(session) && (!query || nameMatches || matchesQuery(session)));
      if (narrowed && !visibleMembers.length && !(nameMatches && !hasNonQueryFilter)) continue;
      if (sortFn) visibleMembers.sort(sortFn);
      else visibleMembers.sort((a, b) => {
        if (a.pinned || b.pinned) return a.pinned && b.pinned ? a.pinOrder - b.pinOrder : a.pinned ? -1 : 1;
        return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
      });
      const latestUpdatedAt = allMembers.reduce((best, s) => (String(s.updatedAt || '') > best ? String(s.updatedAt || '') : best), folder.updatedAt || folder.createdAt || '');
      folderEntries.push({ folder, allMembers, visibleMembers, latestUpdatedAt, autoExpand: narrowed && visibleMembers.length > 0 });
    }

    const standaloneList = activeFolders.length ? list.filter(session => !folderOfChat.has(session.id)) : list;
    if (!standaloneList.length && !folderEntries.length) {
      const empty = document.createElement('p');
      empty.className = 'fs-modal-empty';
      empty.textContent = !all.length ? 'No conversations yet.' : query ? `No chats match “${historySearch.value.trim()}”.` : 'No chats match the filter.';
      historyModal.body.append(empty);
      if (!all.length) reusableHistoryCards.clear();
      return;
    }

    const pinnedFolders = folderEntries.filter(entry => entry.folder.pinned).sort((a, b) => (a.folder.pinnedAt ?? 0) - (b.folder.pinnedAt ?? 0));
    const unpinnedFolders = folderEntries.filter(entry => !entry.folder.pinned).sort((a, b) => String(b.latestUpdatedAt).localeCompare(String(a.latestUpdatedAt)));

    // Pinned folders and pinned chats stand on top whatever the sort, in pin order; each chat shows once.
    const pinnedChats = standaloneList.filter((session) => session.pinned).sort((a, b) => a.pinOrder - b.pinOrder);
    if (pinnedFolders.length || pinnedChats.length) {
      const section = document.createElement('section');
      section.className = 'history-section';
      const heading = document.createElement('h3');
      heading.className = 'history-section-label';
      heading.textContent = 'Pinned';
      const wrap = document.createElement('div');
      wrap.className = 'queue-list';
      for (const entry of pinnedFolders) wrap.append(buildFolderCard(entry, all, folderOfChat, activeFolders));
      for (const session of pinnedChats) wrap.append(buildHistoryCard(session, folderOfChat, activeFolders));
      section.append(heading, wrap);
      historyModal.body.append(section);
    }

    if (unpinnedFolders.length) {
      const section = document.createElement('section');
      section.className = 'history-section';
      const heading = document.createElement('h3');
      heading.className = 'history-section-label';
      heading.textContent = 'Folders';
      const wrap = document.createElement('div');
      wrap.className = 'queue-list';
      for (const entry of unpinnedFolders) wrap.append(buildFolderCard(entry, all, folderOfChat, activeFolders));
      section.append(heading, wrap);
      historyModal.body.append(section);
    }

    const unpinned = standaloneList.filter((session) => !session.pinned);
    const makeUngroupedSection = (label, entries) => {
      const section = historySection(label, entries, folderOfChat, activeFolders);
      if (activeFolders.length) wireUngroupedDrop(section, folderOfChat);
      return section;
    };
    if (sort !== 'recent') { if (unpinned.length) historyModal.body.append(makeUngroupedSection(HISTORY_SORTS.find(([key]) => key === sort)[1], unpinned)); }
    else {
      const active = unpinned.filter((session) => session.active);
      if (active.length) historyModal.body.append(makeUngroupedSection('Active Chats', active));
      const groups = [];
      for (const session of unpinned.filter((entry) => !entry.active)) {
        const label = window.chatTime.chatDayGroup(session.updatedAt, timeOptions());
        if (groups.at(-1)?.label === label) groups.at(-1).sessions.push(session); else groups.push({ label, sessions: [session] });
      }
      for (const group of groups) historyModal.body.append(makeUngroupedSection(group.label || 'Older', group.sessions));
    }
    if (focused?.isConnected && focused !== document.activeElement) focused.focus({ preventScroll: true });
    historyModal.body.scrollTop = scrolled;
  }

  function wireUngroupedDrop(section, folderOfChat) {
    section.addEventListener('dragover', (event) => {
      if (!draggedChatId || !folderOfChat.has(draggedChatId)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      section.classList.add('is-drop-ungroup');
    });
    section.addEventListener('dragleave', (event) => {
      if (!section.contains(event.relatedTarget)) section.classList.remove('is-drop-ungroup');
    });
    section.addEventListener('drop', (event) => {
      section.classList.remove('is-drop-ungroup');
      const chatId = draggedChatId || event.dataTransfer?.getData('text/plain');
      if (!chatId || !folderOfChat.has(chatId)) return;
      event.preventDefault();
      draggedChatId = null;
      vscode.postMessage({ type: 'setChatFolder', chatId, folderId: null });
    });
  }

  const CHAT_ICONS = {
    stop: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="4.5" y="4.5" width="7" height="7" rx="1.5" fill="currentColor"/></svg>',
    pin: PIN_SVG, // the project pin's pushpin
    folder: FOLDER_SVG,
    plus: PLUS_SVG,
    rename: PENCIL_SVG,
    category: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.6 8.3V3.8A1.2 1.2 0 0 1 3.8 2.6h4.5l5.1 5.1a1.4 1.4 0 0 1 0 2l-3.7 3.7a1.4 1.4 0 0 1-2 0z"/><circle cx="5.9" cy="5.9" r="1" fill="currentColor" stroke="none"/></svg>',
    // The Source Control mark: one trunk, one branch splitting off, a node on each end.
    fork: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="4.5" cy="3.5" r="1.6" stroke="currentColor" stroke-width="1.3"/><circle cx="4.5" cy="12.5" r="1.6" stroke="currentColor" stroke-width="1.3"/><circle cx="11.5" cy="4.5" r="1.6" stroke="currentColor" stroke-width="1.3"/><path d="M4.5 5.1v5.8M11.5 6.1c0 2.6-2 3.4-4.3 3.9-1.5.3-2.7.7-2.7 1" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>',
    delete: TRASH_SVG,
  };

  function openChatFolderMenu(trigger, session, currentFolder, folders) {
    if (activeFolderMenu?.trigger === trigger) { closeFolderMenu(); return; }
    closeFolderMenu();
    const menu = document.createElement('div');
    menu.className = 'history-folder-menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', `Move ${session.title || 'chat'} to folder`);
    for (const folder of folders) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'history-folder-menu-item';
      item.setAttribute('role', 'menuitemradio');
      const selected = currentFolder?.id === folder.id;
      item.setAttribute('aria-checked', String(selected));
      const check = document.createElement('span');
      check.className = 'history-folder-menu-check';
      check.innerHTML = selected ? CHECK_SVG : '';
      const name = document.createElement('span');
      name.className = 'history-folder-menu-name';
      name.textContent = folder.name;
      item.append(check, name);
      item.addEventListener('click', (event) => {
        event.stopPropagation();
        closeFolderMenu();
        vscode.postMessage({ type: 'setChatFolder', chatId: session.id, folderId: selected ? null : folder.id });
      });
      menu.append(item);
    }
    if (currentFolder) {
      const divider = document.createElement('div');
      divider.className = 'history-folder-menu-sep';
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'history-folder-menu-item is-remove';
      remove.setAttribute('role', 'menuitem');
      remove.textContent = 'Remove from folder';
      remove.addEventListener('click', (event) => {
        event.stopPropagation();
        closeFolderMenu();
        vscode.postMessage({ type: 'setChatFolder', chatId: session.id, folderId: null });
      });
      menu.append(divider, remove);
    }
    menu.addEventListener('click', (event) => event.stopPropagation());
    document.body.append(menu);
    const rect = trigger.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    const left = Math.max(10, Math.min(rect.right - menuRect.width, window.innerWidth - menuRect.width - 10));
    const top = rect.bottom + 6 + menuRect.height > window.innerHeight - 10 ? Math.max(10, rect.top - menuRect.height - 6) : rect.bottom + 6;
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
    trigger.setAttribute('aria-expanded', 'true');
    activeFolderMenu = { menu, trigger };
    menu.querySelector('button')?.focus();
  }

  function folderMiniMark(session) {
    const cell = document.createElement('span');
    cell.className = 'history-folder-mini';
    const project = session.projectId && railProjects.find(item => item.id === session.projectId);
    if (project) {
      cell.classList.add('is-project');
      cell.style.setProperty('--hue', projectHue(project.id));
      cell.append(projectMark(project));
      return cell;
    }
    const agent = session.latestAgent || (session.models || []).at(-1);
    if (agent && window.AGENT_ICONS?.[agent]) {
      cell.innerHTML = window.AGENT_ICONS[agent];
      return cell;
    }
    cell.classList.add('is-slot');
    return cell;
  }

  function buildFolderCard(entry, allSessions, folderOfChat, activeFolders) {
    const { folder, allMembers, visibleMembers, latestUpdatedAt, autoExpand } = entry;
    const isExpanded = autoExpand || expandedManageFolders.has(folder.id) || editingFolderChatsId === folder.id;
    const hasCurrent = allMembers.some(s => s.id === currentChatId);
    const hasWaiting = allMembers.some(s => s.state === 'waiting');
    const hasRunning = allMembers.some(s => s.state === 'running');
    const hasRecent = allMembers.some(s => s.active);
    const latestAgent = (allMembers.find(s => s.state === 'waiting') || allMembers.find(s => s.state === 'running') || allMembers[0])?.latestAgent
      || (allMembers[0]?.models || []).at(-1);

    const card = document.createElement('article');
    card.className = `history-folder-card${isExpanded ? ' is-expanded' : ''}${folder.pinned ? ' is-pinned' : ''}${hasRunning ? ' is-running' : ''}${hasWaiting ? ' is-waiting' : ''}${hasRecent ? ' is-recent' : ''}${hasCurrent ? ' is-current' : ''}`;
    card.dataset.folderId = folder.id;
    if (latestAgent) card.dataset.agent = latestAgent;

    if (hasRunning && !isExpanded) {
      const orb = document.createElement('span');
      orb.className = 'pending-orb history-spinner';
      orb.setAttribute('aria-hidden', 'true');
      card.append(orb);
    }

    const head = document.createElement('div');
    head.className = 'history-folder-head';
    head.tabIndex = 0;
    head.setAttribute('role', 'button');
    head.setAttribute('aria-expanded', String(isExpanded));
    head.setAttribute('aria-label', `${folder.pinned ? 'Pinned folder' : 'Folder'}: ${folder.name}, ${allMembers.length} chat${allMembers.length === 1 ? '' : 's'}`);

    const thumb = document.createElement('span');
    thumb.className = `history-folder-thumb${allMembers.length ? '' : ' is-empty'}`;
    thumb.setAttribute('aria-hidden', 'true');
    if (allMembers.length) {
      for (const member of allMembers.slice(0, 4)) thumb.append(folderMiniMark(member));
    } else {
      thumb.innerHTML = FOLDER_SVG;
    }

    const info = document.createElement('div');
    info.className = 'history-folder-info';
    const titleRow = document.createElement('div');
    titleRow.className = 'history-folder-title-row';
    const titleEl = document.createElement('span');
    titleEl.className = 'history-folder-title';
    titleEl.textContent = folder.name;
    titleEl.title = folder.name;
    const countEl = document.createElement('span');
    countEl.className = 'history-folder-count';
    countEl.textContent = allMembers.length ? `${allMembers.length} chat${allMembers.length === 1 ? '' : 's'}` : 'Empty';
    titleRow.append(titleEl, countEl);

    const meta = document.createElement('div');
    meta.className = 'history-folder-meta';
    if (allMembers.length) {
      const when = document.createElement('time');
      when.className = 'history-when';
      when.dateTime = latestUpdatedAt;
      when.dataset.at = latestUpdatedAt;
      when.textContent = chatWhen(latestUpdatedAt);
      const names = document.createElement('span');
      names.className = 'history-folder-preview';
      names.textContent = allMembers.slice(0, 3).map(s => s.title || s.preview || 'New chat').join(', ');
      meta.append(when, names);
    } else {
      meta.textContent = 'No chats yet';
    }
    info.append(titleRow, meta);

    const actions = document.createElement('div');
    actions.className = 'history-actions';
    const action = (icon, label, handler, cls = '') => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `history-icon-btn ${cls}`;
      btn.innerHTML = CHAT_ICONS[icon];
      btn.title = label;
      btn.setAttribute('aria-label', label);
      btn.addEventListener('click', (event) => { event.stopPropagation(); handler(btn); });
      actions.append(btn);
      return btn;
    };
    const bundleBtn = action('plus', 'Add or remove chats', () => {
      editingFolderChatsId = editingFolderChatsId === folder.id ? null : folder.id;
      if (editingFolderChatsId === folder.id) expandedManageFolders.add(folder.id);
      renderHistory(historySessions, historyFolders);
    }, 'is-bundle');
    bundleBtn.setAttribute('aria-pressed', String(editingFolderChatsId === folder.id));
    const pinBtn = action('pin', `${folder.pinned ? 'Unpin' : 'Pin'} folder`, () => {
      vscode.postMessage({ type: 'pinChatFolder', id: folder.id, pinned: !folder.pinned });
    }, 'is-pin');
    pinBtn.setAttribute('aria-pressed', String(Boolean(folder.pinned)));
    action('rename', 'Rename folder', () => editTitle(titleEl, folder.name, (name) => vscode.postMessage({ type: 'renameChatFolder', id: folder.id, name })));
    action('delete', 'Delete folder (keeps chats)', () => {
      expandedManageFolders.delete(folder.id);
      if (editingFolderChatsId === folder.id) editingFolderChatsId = null;
      vscode.postMessage({ type: 'deleteChatFolder', id: folder.id });
    }, 'is-danger');

    const chevron = document.createElement('span');
    chevron.className = 'history-folder-chevron';
    chevron.setAttribute('aria-hidden', 'true');
    chevron.innerHTML = CHEVRON_SVG;

    head.append(thumb, info, actions, chevron);
    const toggle = (event) => {
      if (event?.target?.closest('.history-actions') || event?.target?.tagName === 'INPUT') return;
      if (expandedManageFolders.has(folder.id)) {
        expandedManageFolders.delete(folder.id);
        if (editingFolderChatsId === folder.id) editingFolderChatsId = null;
      } else {
        expandedManageFolders.add(folder.id);
      }
      renderHistory(historySessions, historyFolders);
    };
    head.addEventListener('contextmenu', (event) => {
      if (event.target?.tagName === 'INPUT') return;
      event.preventDefault();
      event.stopPropagation();
      showContextMenu(event.clientX, event.clientY, `Actions for ${folder.name}`, [
        { icon: CHAT_ICONS.rename, text: 'Rename folder', action: 'renameFolder', run: () => editTitle(titleEl, folder.name, (name) => vscode.postMessage({ type: 'renameChatFolder', id: folder.id, name })) },
        { icon: CHAT_ICONS.pin, text: folder.pinned ? 'Unpin' : 'Pin', action: 'pinFolder', run: () => vscode.postMessage({ type: 'pinChatFolder', id: folder.id, pinned: !folder.pinned }) },
        { icon: CHAT_ICONS.delete, text: 'Delete folder', action: 'deleteFolder', danger: true, run: () => {
          expandedManageFolders.delete(folder.id);
          if (editingFolderChatsId === folder.id) editingFolderChatsId = null;
          vscode.postMessage({ type: 'deleteChatFolder', id: folder.id });
        } },
      ]);
    });
    head.addEventListener('click', toggle);
    head.addEventListener('keydown', (event) => {
      if (event.target === head && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); toggle(); }
    });
    card.append(head);

    if (editingFolderChatsId === folder.id) {
      const editor = document.createElement('div');
      editor.className = 'history-folder-editor';
      const selected = new Set(folder.chatIds || []);
      const pickList = document.createElement('div');
      pickList.className = 'history-folder-pick-list';
      for (const session of allSessions.slice(0, 60)) {
        const option = document.createElement('label');
        option.className = 'history-folder-pick-row';
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.checked = selected.has(session.id);
        box.addEventListener('change', () => { if (box.checked) selected.add(session.id); else selected.delete(session.id); });
        const title = document.createElement('span');
        title.className = 'history-folder-pick-title';
        title.textContent = session.title || session.preview || 'New chat';
        option.append(box, title);
        const owner = folderOfChat.get(session.id);
        if (owner && owner.id !== folder.id) {
          const tag = document.createElement('span');
          tag.className = 'history-folder-pick-tag';
          tag.textContent = owner.name;
          option.append(tag);
        }
        pickList.append(option);
      }
      const footer = document.createElement('div');
      footer.className = 'history-folder-editor-actions';
      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'cs-btn is-primary';
      saveBtn.textContent = 'Done';
      saveBtn.addEventListener('click', () => {
        editingFolderChatsId = null;
        vscode.postMessage({ type: 'setFolderChats', id: folder.id, chatIds: [...selected] });
      });
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'cs-btn is-quiet';
      cancelBtn.textContent = 'Cancel';
      cancelBtn.addEventListener('click', () => {
        editingFolderChatsId = null;
        renderHistory(historySessions, historyFolders);
      });
      footer.append(saveBtn, cancelBtn);
      editor.append(pickList, footer);
      card.append(editor);
    }

    if (isExpanded) {
      const body = document.createElement('div');
      body.className = 'history-folder-body';
      if (visibleMembers.length) {
        const listWrap = document.createElement('div');
        listWrap.className = 'queue-list';
        for (const session of visibleMembers) listWrap.append(buildHistoryCard(session, folderOfChat, activeFolders));
        body.append(listWrap);
      } else if (editingFolderChatsId !== folder.id) {
        const empty = document.createElement('div');
        empty.className = 'history-folder-empty';
        empty.textContent = 'No chats in this folder yet.';
        const addLink = document.createElement('button');
        addLink.type = 'button';
        addLink.className = 'history-filter-reset';
        addLink.textContent = 'Add chats';
        addLink.addEventListener('click', () => {
          editingFolderChatsId = folder.id;
          renderHistory(historySessions, historyFolders);
        });
        empty.append(addLink);
        body.append(empty);
      }
      card.append(body);
    }

    card.addEventListener('dragover', (event) => {
      if (!draggedChatId) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      card.classList.add('is-drop-target');
    });
    card.addEventListener('dragleave', (event) => {
      if (!card.contains(event.relatedTarget)) card.classList.remove('is-drop-target');
    });
    card.addEventListener('drop', (event) => {
      card.classList.remove('is-drop-target');
      const chatId = draggedChatId || event.dataTransfer?.getData('text/plain');
      if (!chatId) return;
      event.preventDefault();
      event.stopPropagation();
      draggedChatId = null;
      expandedManageFolders.add(folder.id);
      vscode.postMessage({ type: 'setChatFolder', chatId, folderId: folder.id });
    });

    return card;
  }

  function buildHistoryCard(session, folderOfChat = new Map(), activeFolders = []) {
    const currentFolder = folderOfChat.get(session.id) || null;
    const folderSig = activeFolders.length ? [currentFolder?.id || '', activeFolders.map(f => `${f.id}:${f.name}`).join('|')] : '';
    const searchQuery = activeHistoryQuery;
    const searchHit = activeHistoryHostResults ? (historySearchMatches?.get(session.id) || null) : null;
    const signature = JSON.stringify([session, currentChatId, railMarks, timeOptions(), folderSig, searchQuery, searchHit]);
    const existing = reusableHistoryCards.get(session.id);
    if (existing?.dataset.signature === signature) return existing;
    const card = document.createElement('article');
    card.dataset.signature = signature;
    reusableHistoryCards.set(session.id, card);
    // The same look as the rail's Recent tiles: a chat bubble whose rim is white for the chat in this window, blue for
    // one that ran in the last minutes, orange when it waits for you; a running chat wears the orb on its top right.
    card.className = `history-card${session.state ? ` is-${session.state}` : ''}${session.active ? ' is-recent' : ''}${session.id === currentChatId ? ' is-current' : ''}`;
    card.dataset.id = session.id;
    if (activeFolders.length) {
      card.draggable = true;
      card.addEventListener('dragstart', (event) => {
        draggedChatId = session.id;
        card.classList.add('is-dragging');
        event.dataTransfer?.setData('text/plain', session.id);
        if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
      });
      card.addEventListener('dragend', () => {
        draggedChatId = null;
        card.classList.remove('is-dragging');
        historyModal.body.querySelectorAll('.is-drop-target, .is-drop-ungroup').forEach(el => el.classList.remove('is-drop-target', 'is-drop-ungroup'));
      });
    }
    const head = document.createElement('div');
    head.className = 'queue-card-head';
    // (A chat waiting for you says so with its yellow, pulsing rim, not in words.)
    // The providers that answered, as their marks (the name is the tooltip), like the tile in the rail.
    for (const model of session.models || []) {
      const mark = document.createElement('span');
      mark.className = 'agent-mark';
      mark.title = MODEL_LABELS[model] || model;
      mark.setAttribute('aria-label', mark.title);
      mark.innerHTML = (window.AGENT_ICONS && window.AGENT_ICONS[model]) || '';
      head.append(mark);
    }
    const latest = (session.models || []).at(-1);
    if (latest) card.dataset.agent = latest; // the orb's colour
    if (session.state === 'running') {
      const orb = document.createElement('span');
      orb.className = 'pending-orb history-spinner';
      orb.setAttribute('aria-hidden', 'true');
      card.append(orb);
    }
    const titleEl = document.createElement('span');
    titleEl.className = 'history-title';
    const titleText = session.title || session.preview || 'New chat';
    if (searchQuery) renderHighlightedText(titleEl, titleText, searchQuery);
    else titleEl.textContent = titleText;
    titleEl.title = titleText;
    head.append(titleEl);

    // Under the title, left-aligned with every other card's: when it was last active, in the messenger style of
    // chat-time.js, then how long the chat is. The label ages ("5 minutes ago"), so it is refreshed (see below).
    const meta = document.createElement('div');
    meta.className = 'history-meta';
    // Every project the chat worked in, the latest first (they follow the chat as its tools touch other projects).
    const projectNames = session.projectNames?.length ? session.projectNames : [session.projectName].filter(Boolean);
    // Their icons lead the line (up to three, overlapping), the same marks as the rail's tiles.
    const projectIcons = [...new Set([...(session.touchedProjectIds || []), session.projectId])].map(id => railProjects.find(item => item.id === id)).filter(Boolean).slice(0, 3);
    if (projectIcons.length) {
      const icons = document.createElement('span');
      icons.className = 'history-project-icons'; icons.setAttribute('aria-hidden', 'true');
      for (const item of projectIcons) {
        const icon = document.createElement('span'); icon.className = 'history-project-icon'; icon.style.setProperty('--hue', projectHue(item.id));
        icon.append(projectMark(item)); icons.append(icon);
      }
      meta.append(icons);
    }
    if (projectNames.length) {
      const project = document.createElement('span');
      project.className = 'history-projects';
      project.textContent = projectNames.join(', ');
      project.title = projectNames.join('\n');
      meta.append(project);
    }
    const when = document.createElement('time');
    when.className = 'history-when';
    when.dateTime = session.updatedAt || '';
    when.dataset.at = session.updatedAt || '';
    when.textContent = chatWhen(session.updatedAt);
    when.title = fullWhen(session.updatedAt);
    const count = document.createElement('span');
    count.className = 'history-count';
    count.textContent = `${session.messageCount || 0} message${session.messageCount === 1 ? '' : 's'}`;
    meta.append(when, count);
    if (searchHit?.matchCount > 0) {
      const matchBadge = document.createElement('span');
      matchBadge.className = 'history-match-count';
      matchBadge.textContent = `${searchHit.matchCount} match${searchHit.matchCount === 1 ? '' : 'es'}`;
      meta.append(matchBadge);
    }
    if (session.branchCount > 1) {
      const branchPill = document.createElement('button');
      branchPill.type = 'button';
      branchPill.className = 'history-branch-pill';
      branchPill.innerHTML = `${CHAT_ICONS.fork}<span>${session.branchCount}</span>`;
      branchPill.title = `View all ${session.branchCount} connected branches`;
      branchPill.setAttribute('aria-label', `View all ${session.branchCount} connected branches`);
      branchPill.addEventListener('click', (event) => {
        event.stopPropagation();
        closeModal(historyModal.el);
        openBranchTree(session.id);
      });
      meta.append(branchPill);
    }

    const preview = document.createElement('div');
    preview.className = 'queue-prompt history-preview';
    const formatSender = (role, agent) => (role === 'user' ? 'You' : (agent ? (agent.charAt(0).toUpperCase() + agent.slice(1)) : 'AI'));
    if (searchHit && searchHit.snippet) {
      preview.classList.add('is-search-match');
      const sender = document.createElement('span');
      sender.className = 'history-preview-sender';
      sender.textContent = `${formatSender(searchHit.role, searchHit.agent)}: `;
      const text = document.createElement('span');
      text.className = 'history-preview-text';
      renderHighlightedText(text, searchHit.snippet, searchQuery);
      preview.append(sender, text);
    } else if (session.lastMessage && session.lastMessage.text) {
      const sender = document.createElement('span');
      sender.className = 'history-preview-sender';
      sender.textContent = `${formatSender(session.lastMessage.role, session.lastMessage.agent)}: `;
      const text = document.createElement('span');
      text.className = 'history-preview-text';
      const localMatch = searchQuery && buildHistoryHighlightRegex(searchQuery)?.test(session.lastMessage.text);
      if (localMatch) {
        preview.classList.add('is-search-match');
        renderHighlightedText(text, extractLocalSnippet(session.lastMessage.text, searchQuery), searchQuery);
      } else {
        text.textContent = session.lastMessage.text;
      }
      preview.append(sender, text);
    } else {
      preview.textContent = 'No messages yet';
    }

    const actions = document.createElement('div');
    actions.className = 'history-actions';
    const action = (icon, label, handler, cls = '') => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `history-icon-btn ${cls}`;
      btn.innerHTML = CHAT_ICONS[icon];
      btn.title = label;
      btn.setAttribute('aria-label', label);
      btn.addEventListener('click', (event) => { event.stopPropagation(); handler(btn); });
      actions.append(btn);
      return btn;
    };
    if (session.state) action('stop', 'Stop', () => vscode.postMessage({ type: 'stopChat', id: session.id }));
    // Pin keeps the chat at the top of Manage Chats and of the rail's Recent list; it is also the mark of a pinned chat.
    const pin = action('pin', `${session.pinned ? 'Unpin' : 'Pin'} chat`, () => vscode.postMessage({ type: 'pinChat', id: session.id, pinned: !session.pinned }), 'is-pin');
    pin.setAttribute('aria-pressed', String(Boolean(session.pinned)));
    card.classList.toggle('is-pinned', Boolean(session.pinned));
    if (activeFolders.length) {
      const moveBtn = action('folder', currentFolder ? `Folder: ${currentFolder.name}` : 'Move to folder', (btn) => openChatFolderMenu(btn, session, currentFolder, activeFolders), currentFolder ? 'is-folder is-in-folder' : 'is-folder');
      moveBtn.setAttribute('aria-haspopup', 'menu');
      moveBtn.setAttribute('aria-expanded', 'false');
    }
    action('rename', 'Rename', () => editTitle(titleEl, session.title || session.preview || '', (title) => vscode.postMessage({ type: 'renameChat', id: session.id, title })));
    action('category', 'Choose work category', () => vscode.postMessage({ type: 'setChatCategory', id: session.id }));
    action('fork', 'Fork into a new chat', () => { vscode.postMessage({ type: 'forkChat', id: session.id }); closeModal(historyModal.el); });
    const requestDeleteChat = () => {
      const chatTitle = session.title || session.preview || 'New chat';
      const branches = Number(session.branchCount) || 1;
      if (branches > 1) {
        void showConfirmDialog({
          title: 'Delete branched chat?',
          body: `“${chatTitle}” has ${branches} connected branches in its fork tree. Delete only this branch (falling back to the previous branch), or delete the entire tree?`,
          choices: [
            { label: 'This branch', value: 'branch' },
            { label: `All ${branches} branches`, value: 'family', danger: true },
          ],
        }).then((scope) => {
          if (scope !== 'branch' && scope !== 'family') return;
          card.classList.add('is-leaving');
          vscode.postMessage({ type: 'deleteChat', id: session.id, scope });
          showToast(scope === 'family'
            ? `Moved all ${branches} branches of “${chatTitle}” to Recently Deleted (7 days).`
            : `Moved this branch of “${chatTitle}” to Recently Deleted (7 days).`);
        });
        return;
      }
      void showConfirmDialog({
        title: 'Delete chat?',
        body: `“${chatTitle}” will be moved to Recently Deleted and can be recovered for 7 days.`,
        confirmText: 'Delete',
        danger: true,
      }).then((ok) => {
        if (!ok) return;
        card.classList.add('is-leaving');
        vscode.postMessage({ type: 'deleteChat', id: session.id });
        showToast(`Moved “${chatTitle}” to Recently Deleted (7 days).`);
      });
    };
    action('delete', 'Delete', requestDeleteChat, 'is-danger');
    head.append(actions);
    // The whole card opens the chat; whatever runs in the current one keeps going in the background.
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.setAttribute('aria-label', `Open chat${session.state === 'waiting' ? ' (waiting for your input)' : ''}: ${session.title || session.preview || 'New chat'}`);
    if (session.state === 'waiting') card.title = 'Waiting for your input';
    const open = (event) => {
      if (event?.target?.closest('.history-actions, .history-branch-pill') || event?.target?.tagName === 'INPUT') return;
      if (session.id !== currentChatId) vscode.postMessage({ type: 'restoreChat', id: session.id });
      closeModal(historyModal.el);
    };
    card.addEventListener('click', open);
    card.addEventListener('contextmenu', (event) => {
      if (event.target?.tagName === 'INPUT') return;
      event.preventDefault();
      event.stopPropagation();
      const entries = [
        { icon: CHAT_ICONS.rename, text: 'Rename', action: 'renameChat', run: () => editTitle(titleEl, session.title || session.preview || '', (title) => vscode.postMessage({ type: 'renameChat', id: session.id, title })) },
        { icon: CHAT_ICONS.pin, text: session.pinned ? 'Unpin' : 'Pin', action: 'pinChat', run: () => vscode.postMessage({ type: 'pinChat', id: session.id, pinned: !session.pinned }) },
        { icon: CHAT_ICONS.fork, text: 'Fork chat', action: 'forkChat', run: () => { vscode.postMessage({ type: 'forkChat', id: session.id }); closeModal(historyModal.el); } },
      ];
      if (session.branchCount > 1) {
        entries.push({ icon: CHAT_ICONS.fork, text: `View branches (${session.branchCount})`, action: 'viewBranches', run: () => { closeModal(historyModal.el); openBranchTree(session.id); } });
      }
      if (session.state) entries.push({ icon: CHAT_ICONS.stop, text: 'Stop', action: 'stopChat', run: () => vscode.postMessage({ type: 'stopChat', id: session.id }) });
      entries.push({ icon: CHAT_ICONS.delete, text: 'Delete', action: 'deleteChat', danger: true, run: requestDeleteChat });
      showContextMenu(event.clientX, event.clientY, `Actions for ${session.title || session.preview || 'chat'}`, entries);
    });
    card.addEventListener('keydown', (event) => {
      if (event.target === card && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); open(); }
    });
    card.prepend(head, meta, preview);
    window.shapeBubbleCard?.(card);
    return card;
  }

  function historySection(label, sessions, folderOfChat = new Map(), activeFolders = []) {
    const section = document.createElement('section');
    section.className = 'history-section';
    if (label) {
      const heading = document.createElement('h3');
      heading.className = 'history-section-label';
      heading.textContent = label;
      section.append(heading);
    }
    const wrap = document.createElement('div');
    wrap.className = 'queue-list';
    for (const session of sessions) wrap.append(buildHistoryCard(session, folderOfChat, activeFolders));
    section.append(wrap);
    return section;
  }


  window.addEventListener('message', (event) => {
    const message = event.data;
    // Chat navigation reveals the thread instead of leaving a popup over it.
    if (message.type === 'chatLoading' || message.type === 'chatLoaded') {
      waitingToSend = null;
      promptInput.readOnly = false;
      document.querySelectorAll('.fs-modal:not([hidden])').forEach(closeModal);
    }
    if (logViewer?.handle(message)) return;
    switch (message.type) {
      case 'openLogs': if (logsModal.el.hidden) openLogs(message.level); break;
      case 'webviewVisibility': panelVisible = message.visible !== false; syncWebviewVisibility(); break;
      case 'pdfReviewSaved': {
        const finish = pendingPdfReviews.get(message.requestId);
        pendingPdfReviews.delete(message.requestId);
        finish?.(message.error);
        break;
      }
      case 'attachmentSaved': {
        if (message.requestId) { attachmentFinished(message.requestId, message.attachment); break; }
        if (message.chatId && message.chatId !== currentChatId) {
          const draft = chatDrafts.get(message.chatId) || (!message.dropId ? { text: '', files: [], mentions: [] } : null);
          if (draft) { draft.files.push(message.attachment); chatDrafts.set(message.chatId, draft); }
          if (message.dropId) vscode.postMessage({ type: 'saveDraft', chatId: message.chatId, dropId: message.dropId });
        } else { attachments.push(message.attachment); renderAttachments(message.dropId); }
        break;
      }
      case 'attachmentFailed': {
        if (message.uriDropId) {
          const drop = pendingUriDrops.get(message.uriDropId);
          if (drop?.chatId === message.chatId && message.chatId === currentChatId) {
            drop.errorReported = true;
            showToast(message.error, { error: true });
          }
          break;
        }
        if (!message.requestId) { showToast(message.error || 'Could not attach the file.', { error: true }); break; }
        attachmentFinished(message.requestId, null, message.error || 'Could not attach the image.');
        break;
      }
      case 'uriDropFinished': finishUriDrop(message.uriDropId, message.chatId, message.ok === true); break;
      case 'activeEditorFile': {
        if (typeof message.enabled === 'boolean') suggestActiveFileEnabled = message.enabled;
        activeEditorFile = message.file && typeof message.file.uri === 'string' ? message.file : null;
        if (attachingSuggestedUri && (!activeEditorFile || activeEditorFile.uri !== attachingSuggestedUri)) attachingSuggestedUri = '';
        renderSuggestedFile();
        break;
      }
      case 'suggestedFileAttachDone': {
        if (!message.uri || attachingSuggestedUri === message.uri) attachingSuggestedUri = '';
        renderSuggestedFile();
        if (message.ok) promptInput.focus();
        break;
      }
      case 'attachmentRenamed': {
        const at = attachments.findIndex((item) => item.path === message.from);
        if (at >= 0) {
          attachments[at] = { ...attachments[at], ...message.attachment, dims: attachments[at].dims };
          renderAttachments();
        }
        for (const chip of document.querySelectorAll('.attachment-chip')) {
          if (chip._attachment && (chip._attachment.path === message.from || chip._attachment.path === message.attachment?.path)) {
            Object.assign(chip._attachment, message.attachment, { dims: chip._attachment.dims });
            const img = chip.querySelector('img');
            if (img && message.attachment?.uri) img.src = message.attachment.uri;
            chip._syncChip?.();
          }
        }
        break;
      }
      case 'attachmentMarkedUp': {
        // The marked copy (or, with no marks left, the original) takes the old file's place in the composer.
        const at = attachments.findIndex((item) => item.path === message.from);
        if (at >= 0) { attachments[at] = message.attachment; renderAttachments(); }
        else if (message.chatId && message.chatId !== currentChatId) {
          const draft = chatDrafts.get(message.chatId), index = draft?.files.findIndex((item) => item.path === message.from) ?? -1;
          if (index >= 0) draft.files[index] = message.attachment;
        }
        break;
      }
      case 'attachmentCopied': {
        if (message.ok) showToast(`Copied ${message.name || 'image'} to clipboard.`);
        else showToast(message.error || 'Could not copy image to the clipboard.', { error: true });
        break;
      }
      case 'attachmentDownloaded': {
        if (message.name) showToast(`Saved ${message.name}`);
        break;
      }
      case 'history': {
        // A rename in progress would lose its text to a live refresh; its own save refreshes again.
        if (typeof message.chatFoldersEnabled === 'boolean') chatFoldersEnabled = message.chatFoldersEnabled;
        renderHistory(message.sessions, Array.isArray(message.folders) ? message.folders : [], Array.isArray(message.deletedSessions) ? message.deletedSessions : historyDeletedSessions);
        if (!historyModal.el.hidden && !historyViewTrash && historySearch.value.trim()) requestHistorySearch({ immediate: true });
        railSessions = message.sessions || []; renderProjectList();
        if (!projectAnchorMenu.hidden) renderProjectAnchorMenu();
        const activeFamily = (message.sessions || []).find((s) => s.id === currentChatId || (Array.isArray(s.branchIds) && s.branchIds.includes(currentChatId)));
        const branches = activeFamily?.branchCount || 1;
        if (branches !== currentChatBranchCount) {
          updateTreeBadge(branches);
          if (!treeModal.el.hidden) gitTree?.refresh();
        }
        break;
      }
      case 'historySearchResults': {
        if (message.requestId !== historySearchReqId) break;
        const resolved = normalizeHistorySearchQuery(message.query);
        if (resolved !== normalizeHistorySearchQuery(historySearch.value)) break;
        historySearchResolvedQuery = resolved;
        historySearchMatches = resolved ? new Map(Object.entries(message.matches || {})) : null;
        renderHistory(historySessions, historyFolders, historyDeletedSessions);
        break;
      }
      case 'project': {
        railProjectsLoaded = true;
        projectList.removeAttribute('aria-busy');
        projectBar.hidden = false;
        railProjects = message.projects || []; railActiveProject = message.project?.id || null; railChatId = message.chatId || railChatId;
        if (Array.isArray(message.projectFolders)) railProjectFolders = message.projectFolders;
        railPinnedProjects = (Array.isArray(message.pinnedProjectIds) ? message.pinnedProjectIds : [])
          .filter((id, index, ids) => railProjects.some(project => project.id === id) && ids.indexOf(id) === index).slice(0, 2);
        syncActiveRailBranch();
        const tiles = projectList.isConnected && railProjects.length; // tiles and All projects cover it; the picker stays for an empty rail
        projectBtn.hidden = Boolean(tiles); projectBtn.textContent = message.project?.name || 'Choose project';
        // The project list carries the webview icon URI; the active record can be the raw project.
        renderProjectAnchor(railProjects.find(project => project.id === railActiveProject) || message.project || null, Boolean(message.required));
        syncComposerPlaceholder();
        renderProjectList();
        const marks = JSON.stringify(railProjects.map((item) => [item.id, item.name, item.iconUri]));
        if (marks !== railMarks) { railMarks = marks; window.dispatchEvent(new Event('rail-projects')); } // cross-project previews redraw their icons
        if (historySessions.length && !historyModal.body.querySelector('input.title-edit')) renderHistory(historySessions, historyFolders); // the chats' project icons follow a rename or a new icon
        projectBtn.title = message.project ? (message.project.root || 'Planning project — attach a folder through Manage projects') : 'Select a project before sending this chat';
        projectBtn.classList.toggle('needs-project', Boolean(message.required));
        break;
      }
      case 'worktree': {
        const info = message.worktree;
        worktreeChip.hidden = !info;
        if (!info) { syncProjectAnchorWorktree(null); break; }
        const label = info.branch.replace(/^clanker\//, '');
        worktreeChip.querySelector('span').textContent = info.missing ? 'worktree missing' : `${label}${info.dirty ? ` · ${info.dirty}` : ''}`;
        if (info.dirty > 0 && !info.missing) worktreeChip.dataset.count = String(info.dirty); else delete worktreeChip.dataset.count;
        worktreeChip.classList.toggle('is-dirty', info.dirty > 0);
        worktreeChip.classList.toggle('is-missing', Boolean(info.missing));
        worktreeChip.title = info.missing ? `The worktree folder is gone: ${info.path}\nType /worktree remove to go back to the project folder.`
          : `This chat works in its own worktree on ${info.branch}\n${info.path}\n${info.dirty} uncommitted file${info.dirty === 1 ? '' : 's'}${info.ahead ? `, ${info.ahead} commit${info.ahead === 1 ? '' : 's'} ahead` : ''}`;
        syncProjectAnchorWorktree(info);
        break;
      }
      // Settings changed how many projects and chats the rail lists.
      case 'sidebarControls': if (Array.isArray(message.value)) applySidebarControls(message.value); break;
      case 'feedbackState': showFeedbackReplies(message.reports); feedback.state(message); break;
      case 'feedbackDone': showFeedbackReplies(message.reports); feedback.done(message); break;
      case 'feedbackInbox': showFeedbackReplies(message.reports); feedback.inbox(message); break;
      case 'openFeedback': openFeedback(message.kind); break;
      case 'railLimits': window.RAIL_LIMITS = message.value; renderProjectList(); window.dispatchEvent(new Event('rail-limits')); break;
      case 'cadUpAxis':
        window.CAD_UP_AXIS = message.axis;
        window.cadViewer?.setDefaultUpAxis?.(message.axis);
        window.dispatchEvent(new CustomEvent('cad-up-axis-changed', { detail: { axis: message.axis } }));
        break;
      case 'editorTheme': editorTheme = message.theme; void applyEditorTheme().catch(() => {}); break;
      // A chat switch has started: the old thread goes, shimmering placeholders stand in until chatLoaded renders the new one.
      case 'chatLoading': {
        historyStart = 0; historyUserStart = 0; loadingHistory = false; historyRequest++;
        settleFindLoad(false);
        isChatSwitching = true;
        Object.values(startWaits).forEach(clearStartWait);
        chatLoadingQueueCount = message.queueCount === null ? null : Math.max(0, Number(message.queueCount) || 0);
        renderTurnQueue();
        renderScheduleTime();
        pendingAssistantBodies.clear();
        resetVoiceCorrections(); lastVoiceDraft = null; voiceSource = '';
        if (editingQueue) finishQueueEdit();
        clearEmptyState();
        const bar = (width) => `<i class="skeleton" style="width:${width}%"></i>`;
        transcriptEl.innerHTML = `<div class="chat-skeleton" aria-busy="true" aria-label="Loading chat">
          <div class="skel-user"><i class="skeleton" style="width:58%"></i></div>
          <div class="skel-reply">${[92, 84, 68].map(bar).join('')}</div>
          <div class="skel-user"><i class="skeleton" style="width:42%"></i></div>
          <div class="skel-reply">${[88, 61].map(bar).join('')}</div></div>`;
        break;
      }
      case 'chatSynced':
      case 'chatLoaded': {
        if (message.type === 'chatSynced' && message.chat?.id !== currentChatId) break;
        isChatSwitching = false;
        if (message.chat?.id !== currentChatId) {
          Object.values(startWaits).forEach(clearStartWait);
          refreshStartWait();
          resetVoiceCorrections(); lastVoiceDraft = null; voiceSource = ''; dismissedVoiceTerms.clear();
          if (editingQueue) finishQueueEdit();
          if (currentChatId) chatDrafts.set(currentChatId, { text: promptInput.value, files: attachments.slice(), mentions: [...mentioned], skills: selectedSkills.slice(), quotes: replyQuotes.slice() });
          const draft = chatDrafts.get(message.chat?.id);
          const restored = extractLeadingQuotes(message.chat?.draft);
          selectedSkills = draft?.skills || restored.skills;
          promptInput.value = draft?.text ?? restored.body;
          attachments = draft?.files || message.chat?.draftFiles || [];
          replyQuotes = draft?.quotes ?? restored.quotes;
          mentioned.clear();
          for (const mention of draft?.mentions || []) mentioned.add(mention);
          workspaceFiles = null; workspaceRoot = '';
          currentChatId = message.chat?.id;
          closeSlashMenu(); renderAttachments(); renderReplyQuotes(); renderMentions(); autoGrow();
        }
        if (message.chat?.branchCount != null) updateTreeBadge(message.chat.branchCount);
        else {
          const activeFamily = historySessions.find((s) => s.id === currentChatId || (Array.isArray(s.branchIds) && s.branchIds.includes(currentChatId)));
          updateTreeBadge(activeFamily?.branchCount || 1);
        }
        // The extension keeps every chat's queue running, independently of the visible thread.
        awaitingInterruptAck = false;
        pendingRevertSendFirst = false;
        const state = vscode.getState();
        // Migrate all old queues, including chats not currently shown. A host acknowledgement removes each old copy.
        const legacy = { ...state?.queues };
        if (state?.queue?.chatId && !legacy[state.queue.chatId]) legacy[state.queue.chatId] = state.queue.turns;
        for (const [chatId, turns] of Object.entries(legacy)) if (Array.isArray(turns) && turns.length) vscode.postMessage({ type: 'importTurnQueue', chatId, turns });
        turnQueue = receiveQueueTurns(message.chat?.turnQueue?.turns, currentChatId);
        receiveQueueOrder(message.chat?.turnQueue?.order);
        queuePaused = message.chat?.turnQueue?.paused === true;
        const pendingScheduled = message.chat?.scheduledPending;
        chatLoadingQueueCount = !schedulerQueueLoaded && (pendingScheduled === null || (typeof pendingScheduled === 'number' && pendingScheduled > 0)) ? pendingScheduled : 0;
        busy = false;
        resetThought();
        resetAgents(); // the new chat's own agents follow in a subagentReplay
        restoreChat(message.chat, message.running, message.type === 'chatSynced');
        chatFind?.reset(); // matches belong to the chat on screen
        renderTurnQueue();
        restoreAgents();
        setBusy(Boolean(message.running));
        break;
      }
      case 'chatHistory': prependHistory(message); break;
      case 'findResults':
        if (message.chatId !== currentChatId) break;
        if (pendingQuoteSearch && pendingQuoteSearch.requestId === message.requestId) pendingQuoteSearch.finish(message.turns || []);
        else chatFind?.onResults(message);
        break;
      case 'toolOutput': receiveToolOutput(message); break;
      case 'toolQuoteResolved': receiveToolQuoteResolved(message); break;
      case 'filePreviewSize':
        previewWaiting.get(message.requestId)?.onImageSize?.(message);
        break;
      case 'filePreview': {
        const pending = previewWaiting.get(message.requestId);
        previewWaiting.delete(message.requestId);
        pending?.finish(message);
        break;
      }
      case 'startWaiting': {
        if (isChatSwitching || (message.chatId && message.chatId !== currentChatId)) break;
        showStartWait(message);
        break;
      }
      case 'turnQueue': {
        // Clear acknowledged legacy copies before checking visibility, so they can't reappear on a later switch.
        try {
          const state = vscode.getState() || {};
          const queues = { ...state.queues };
          delete queues[message.chatId];
          const next = { ...state, queues };
          if (next.queue?.chatId === message.chatId) delete next.queue;
          vscode.setState(next);
        } catch {}
        if (message.chatId !== currentChatId) break;
        const transportFocused = document.activeElement?.matches('.queue-transport');
        turnQueue = receiveQueueTurns(message.turns, currentChatId);
        overlayModelPicks();
        receiveQueueOrder(message.order);
        for (const warning of transcriptEl.querySelectorAll('.queue-usage-warning')) if (!turnQueue.some(turn => turn.id === warning.dataset.queueId)) warning.remove();
        for (const button of transcriptEl.querySelectorAll('.continue-at-reset')) if (hasQueuedContinue(button.dataset.resetAgent)) button.remove();
        queuePaused = message.paused === true;
        renderTurnQueue();
        renderComposerState();
        if (transportFocused) queueStrip.querySelector('.queue-transport')?.focus({ preventScroll: true });
        break;
      }
      // Auto mode is a standing preference, not a one-shot pick — keep the
      // Auto tab selected across turns instead of jumping to whichever
      // agent this particular message landed on (the resolved agent still
      // shows as the role label on the reply bubble itself).
      case 'quotas': {
        lastQuotas = message.quotas || {};
        tickQueueCountdown();
        for (const quota of modelMenu.querySelectorAll('.model-group-head')) {
          const agent = quota.parentElement.querySelector('.model-option')?.dataset.agent;
          quota.querySelector('.model-group-quota').textContent = quotaText(agent);
        }
        // Usage is back: a limit this session no longer holds, and an unused "Continue when … resets"
        // has nothing left to wait for.
        for (const agent of AGENT_IDS) {
          if (!hasHeadroom(agent)) continue;
          limitHitAgents.delete(agent);
          transcriptEl.querySelectorAll(`.continue-at-reset[data-reset-agent="${agent}"]:not(:disabled)`).forEach((btn) => {
            if (agent === 'gemini' && limitActive(btn.closest('.msg-assistant')?.dataset.raw) === true) return;
            btn.remove();
          });
        }
        refreshScheduleDefault();
        break;
      }
      case 'setActive': {
        selectModel(message.modelId, { notifyExtension: false });
        break;
      }
      case 'micState': applyMicState(message); break;
      case 'micVolume': {
        const rms = Math.max(0, Number(message.rms) || 0);
        const peak = Math.max(0, Number(message.peak) || 0);
        const crest = Math.min(peak, rms * 4);
        const legacyEnergy = rms * 0.78 + crest * 0.22;
        const legacyLevel = legacyEnergy <= 0.0035 ? 0 : Math.min(1, ((legacyEnergy - 0.0035) / 0.0915) ** 0.58);
        const level = Math.max(0, Math.min(1, Number.isFinite(Number(message.level)) ? Number(message.level) : legacyLevel));
        const now = performance.now();
        micLevel = Number.isFinite(message.displayLevel) ? Math.max(0, Math.min(1, message.displayLevel)) : level;
        micLevelAt = now;
        if (REDUCED_MOTION.matches && micBtn.classList.contains('recording') && level > VOICE_SPEECH) {
          voiceStatus.toggleAttribute('data-signal', true);
          clearTimeout(voiceSignalTimer);
          voiceSignalTimer = setTimeout(() => voiceStatus.removeAttribute('data-signal'), 700);
        }
        // Hands-free end: once real speech has been heard, a pause of VOICE_SILENCE_MS stops and transcribes, like a click would.
        if (level > VOICE_SPEECH) { speechMs += lastVolumeAt ? Math.min(now - lastVolumeAt, 100) : 40; lastSpeechAt = now; }
        lastVolumeAt = now;
        if (window.VOICE_SILENCE_MS && !voiceHold && !voiceStopSent && speechMs >= VOICE_MIN_SPEECH_MS && now - lastSpeechAt > window.VOICE_SILENCE_MS) {
          voiceStopSent = true;
          vscode.postMessage({ type: 'micToggle' });
        }
        break;
      }
      case 'voiceError': {
        showToast(message.message || 'Voice input failed.', { error: true });
        break;
      }
      // Dictation never selects a model or sends: routing runs when the draft is submitted.
      case 'voiceResult': {
        const text = message.output?.cleanedPrompt || '';
        if (message.warning) showToast(message.warning, { error: true });
        if (text) {
          resetVoiceCorrections(); dismissedVoiceTerms.clear();
          const { prefix, suffix } = insertVoiceDraft(text);
          lastVoiceDraft = { original: text, prefix, suffix };
          voiceSource = `${voiceSource}\n${text}`;
          if (!prefix.trim() && !suffix.trim() && message.output.promptTitle) namedDraft = { title: message.output.promptTitle, composerText: composedPromptText(), chatId: currentChatId };
        }
        break;
      }
      case 'polishResult': {
        if (message.requestId !== polishRequest) break;
        setPolishing(false);
        if (message.error) { showToast(message.error, { error: true }); break; }
        if (polishSource?.chatId !== currentChatId || polishSource.text !== composedPromptText() || polishSource.editingQueue !== editingQueue) break;
        if (message.text && message.text !== promptInput.value) { applyPolished(message.text); showToast('Prompt polished. Ctrl+Z restores what you wrote.'); }
        else showToast('Nothing to improve. The prompt is already clear.');
        if (message.promptTitle) namedDraft = { title: message.promptTitle, composerText: composedPromptText(), chatId: currentChatId };
        break;
      }
      case 'voiceDictionarySuggestions': {
        if (message.requestId === voiceEditRequest) showVoiceCorrections(message.terms || []);
        break;
      }
      case 'voiceTermsLearned': {
        if (message.terms?.length) showToast(`Added to voice dictionary: ${message.terms.join(', ')}`);
        // Rows are matched by word: typing after the countdown started bumps the request id but the save is still theirs.
        for (const row of [...voiceDictionaryBud.children]) if (message.terms?.includes(row.dataset.term)) row.remove();
        voiceDictionaryBud.hidden = !voiceDictionaryBud.childElementCount;
        break;
      }
      case 'voiceDictionaryError': {
        showToast(message.message, { error: true });
        const row = [...voiceDictionaryBud.children].find(row => row.dataset.term === message.term);
        if (row) {
          row.dataset.state = 'error'; row.style.setProperty('--dictionary-remaining', '0');
          row.querySelector('.voice-dictionary-label').textContent = `Could not add “${message.term}” to dictionary`;
          row.querySelector('.voice-dictionary-retry').hidden = false;
          const confirmBtn = row.querySelector('.voice-dictionary-confirm');
          if (confirmBtn) confirmBtn.hidden = true;
          row.querySelector('.voice-dictionary-cancel').disabled = false;
        }
        break;
      }
      // aiChatPanel.injectPrompt with submit:false (e.g. a batch dispatch the
      // user should review before sending) drops the prompt into the
      // composer instead of sending it immediately.
      // Files dropped in, or sent here from the Explorer's "Add to Clanker Controller".
      case 'insertMentions': {
        const paths = message.paths || [];
        if (message.chatId && message.chatId !== currentChatId) {
          const draft = chatDrafts.get(message.chatId);
          if (draft && paths.length) {
            const separator = draft.text && !/\s$/.test(draft.text) ? ' ' : '';
            draft.text += separator + paths.map(file => `@${file} `).join('');
            draft.mentions.push(...paths);
          }
          if (message.dropId) vscode.postMessage({ type: 'saveDraft', chatId: message.chatId, dropId: message.dropId });
          break;
        }
        const intent = waitingToSend;
        const batch = pendingUriDrops.get(message.uriDropId);
        const expected = batch?.chatId === currentChatId && intent?.chatId === currentChatId && intent.text === promptInput.value;
        insertMentions(paths, false, message.dropId);
        if (expected) intent.text = promptInput.value;
        promptInput.focus();
        break;
      }
      // Structured selection from VS Code editor, diagnostic Quick Fix, terminal, or Git diff.
      case 'addReplyQuote': {
        addReplyQuote(message.text, message.source || '', { kind: message.kind || '', path: message.path || '' });
        if (message.draft && !promptInput.value.trim() && !composerEl.classList.contains('is-voice')) {
          promptInput.value = message.draft;
          autoGrow();
          promptInput.setSelectionRange?.(0, promptInput.value.length);
        }
        promptInput.focus();
        break;
      }
      case 'attachSkill':
        closeModal(settingsModal.el);
        if (message.name) attachSkill(message.name);
        promptInput.focus();
        break;
      case 'prefillPrompt': {
        if (message.routingConfig || message.closeSettings) closeModal(settingsModal.el);
        if (message.closeLogs) closeModal(logsModal.el);
        if (editingQueue) finishQueueEdit();
        const rawPrefill = (message.insertByAgent && message.insertByAgent[activeAgent]) || message.text || '';
        const prefillParts = extractLeadingQuotes(rawPrefill);
        promptInput.value = prefillParts.body;
        selectedSkills = prefillParts.skills;
        replyQuotes = prefillParts.quotes;
        renderReplyQuotes({ syncEdit: false });
        if (Array.isArray(message.files)) attachments = message.files;
        pendingRevertSendFirst = Boolean(message.sendFirst);
        renderAttachments();
        autoGrow();
        renderComposerState();
        promptInput.selectionStart = promptInput.selectionEnd = promptInput.value.length;
        promptInput.focus();
        break;
      }
      // P17-Z: a task taken off the schedule. Send Now goes through Auto (next in line if a turn is running);
      // Unschedule lands it in the composer as an editable draft with its attachments.
      case 'restoreScheduledDraft': {
        const files = Array.isArray(message.files) ? message.files : [];
        const text = message.text || '';
        if (message.sendNow) {
          const turn = { id: `${Date.now()}-now`, text, promptTitle: message.promptTitle, modelId: message.modelId || 'auto', attachments: files.map((file) => file.path), files };
          if (busy) { turnQueue.unshift(turn); renderTurnQueue(); } else dispatchTurn(turn);
          break;
        }
        editQueuePrompt({ text, files, modelId: message.modelId, promptTitle: message.promptTitle }, message.taskId, { chooseModel: Boolean(message.chooseModel), schedule: message.schedule });
        if (message.chooseModel) openModelMenu();
        break;
      }
      // Forward-compatible with the Unified Event Protocol the headless
      // streaming bridge (P13-E) will emit; inert until that lands.
      case 'thought': {
        if (!isCompacting) appendThought(message.text || '');
        break;
      }
      case 'subagent_start':
      case 'subagent_event':
      case 'subagent_end':
      case 'subagent_status': applySubagent(message); break;
      case 'subagentDetails': applyAgentDetails(message); break;
      case 'subagentReplay': // the host's log is the complete one; it replaces the restored copy
        if (message.events?.length) resetAgents();
        for (const event of message.events || []) applySubagent(event);
        break;
      case 'delta': {
        if (isCompacting) {
          if (/^(Claude|Gemini|Codex) error:/i.test(message.text || '')) {
            if (activeCompactDivider) activeCompactDivider.dataset.failed = 'true';
            appendNotice(message.text);
          }
          break;
        }
        foldThought({ immediate: true });
        appendAssistantDelta(message.text, message.model || turnRoutedAgent, turnModelLabel, turnRoleName);
        break;
      }
      case 'tool_start': {
        if (isCompacting) break;
        const isTodo = toolKind(message.name) === 'todo';
        const existing = message.update && message.toolId ? toolCards.get(message.toolId) : null;
        if (existing) {
          const nextCommand = message.command || message.file || '';
          const info = toolInfo.get(existing);
          if (info && nextCommand) info.command = nextCommand;
          const label = existing.querySelector('.tool-label');
          if (label && nextCommand) { label.textContent = nextCommand; label.title = nextCommand; }
          existing.classList.toggle('is-running', !message.done);
          if (!message.done && !existing.dataset.startedAt) existing.dataset.startedAt = String(message.startedAt || Date.now());
          if (pendingEl.isConnected) renderPendingClock();
          resetToolView(existing, message.output || '');
          if (isTodo && !existing.dataset.userCollapsed) { existing.open = true; openTodo = existing; ensureToolView(existing); }
          break;
        }
        if (isTodo) {
          foldThought();
          foldToolSteps();
          if (openTodo) collapseTodoCard(openTodo);
        } else {
          settleThought();
        }
        noteWorkingFile(message.file);
        openToolCard = appendToolCard({ name: message.name, command: message.command || message.file, intent: message.summary, output: { text: message.output || '' }, toolId: message.toolId, done: message.done, diff: message.diff, startedAt: message.startedAt, durationMs: message.durationMs });
        if (!restoringHistory && !message.done && isImageGenTool(message)) {
          const genKey = `tool:${message.toolId || openToolCard?.dataset.toolId || 'current'}`;
          startImageGen(genKey, { agent: message.agent || turnRoutedAgent, label: imageGenTitle(message.command || message.summary) });
        }
        if (isTodo && openToolCard) {
          openToolCard.open = true;
          openTodo = openToolCard;
          ensureToolView(openToolCard);
          syncPending();
        }
        break;
      }
      case 'livePreview': {
        if (isCompacting) break;
        if (message.chatId && currentChatId && message.chatId !== currentChatId) break;
        renderLivePreviewCard(message, currentTurnEl);
        break;
      }
      case 'tool_end': {
        if (isCompacting) break;
        const card = message.toolId ? toolCards.get(message.toolId) : openToolCard;
        finishToolCard(card, message);
        const genKey = (message.toolId && liveImageGens.has(`tool:${message.toolId}`) && `tool:${message.toolId}`)
          || (card?.dataset.toolId && liveImageGens.has(`tool:${card.dataset.toolId}`) && `tool:${card.dataset.toolId}`)
          || (liveImageGens.has('tool:current') && 'tool:current')
          || null;
        if (genKey) {
          const file = message.generatedImage || (parseLocalImageRef(message.file)?.file) || extractGeneratedImagePath(message.output);
          const firstImg = Array.isArray(message.images) && message.images[0]?.data
            ? `data:${message.images[0].mediaType || 'image/png'};base64,${message.images[0].data}`
            : '';
          if (file || firstImg || message.error) resolveImageGen(genKey, { file, dataUri: firstImg, error: Boolean(message.error) });
        }
        if (card === openToolCard) openToolCard = null;
        break;
      }
      case 'tool_progress': {
        if (!isCompacting) updateToolProgress(toolCards.get(message.toolId), message);
        break;
      }
      case 'question_required': {
        appendQuestionCard({ ...message, questions: Array.isArray(message.questions) ? message.questions : [] });
        break;
      }
      case 'approval_cancelled': {
        const card = pendingCards.get(message.actionId);
        if (card) { settleCard(card, 'No longer needed', 'denied'); pendingCards.delete(message.actionId); }
        break;
      }
      case 'notice': {
        if (message.text) appendNotice(message.text, null, message.kind === 'memory' ? { kind: 'memory', detail: message.detail } : undefined);
        break;
      }
      case 'provider_notice': {
        if (!isCompacting && !message.compacting) appendNotice(message.text, message);
        break;
      }
      case 'toast': {
        if (message.text) showToast(String(message.text), { error: message.error === true });
        break;
      }
      case 'queueUsageWarning': {
        if (message.chatId && message.chatId !== currentChatId) break;
        let warning = [...transcriptEl.querySelectorAll('.queue-usage-warning')].find(el => el.dataset.queueId === message.id);
        if (!warning) {
          warning = document.createElement('div');
          warning.className = 'queue-usage-warning';
          warning.dataset.queueId = message.id;
          warning.setAttribute('role', 'alert');
          warning.innerHTML = `${WARN_SVG}<span></span><button type="button" class="context-compact">Schedule at reset</button>`;
          warning.querySelector('button').addEventListener('click', () => queueAction('scheduleQueuedTurn', { id: message.id, agent: message.agent }));
          transcriptEl.append(warning);
        }
        warning.querySelector('span').textContent = message.text;
        const last = [...transcriptEl.querySelectorAll('.msg-assistant')].pop();
        if (last && isLimitNotice(last.dataset.raw)) {
          turnRoutedAgent = message.agent || lastReplyAgent();
          offerContinueAtReset(last);
        }
        scrollTranscriptToEnd();
        break;
      }
      // The queue is waiting for a signed-out CLI (lib/auth-gate.js): what is wrong, the button that fixes it, and a re-check.
      case 'authHold': {
        if (message.chatId && message.chatId !== currentChatId) break;
        renderAuthHold(message);
        break;
      }
      // Answered in another window showing this chat: the card settles here exactly as it did there.
      case 'cardSettled': {
        const card = pendingCards.get(message.actionId);
        if (card) { settleCard(card, message.text, message.tone); pendingCards.delete(message.actionId); }
        break;
      }
      case 'binary_missing': {
        appendBinaryMissingCard({ agent: message.agent, checked: Array.isArray(message.checked) ? message.checked : [] });
        break;
      }
      case 'contextReset': {
        appendContextReset(message);
        break;
      }
      case 'compacting': {
        // The handoff streams invisibly; its thinking and compaction share one live status.
        nextUserIndex++;
        isCompacting = true;
        currentAssistantBubble = null;
        currentTurnEl = null;
        turnAnchor = null;
        appendCompactDivider(message.auto, true);
        renderContextGauge(null);
        setBusy(true);
        break;
      }
      case 'usage': {
        renderContextGauge({ agent: message.agent, tokens: message.contextTokens, limit: message.contextWindow, estimated: message.estimated });
        break;
      }
      case 'workspaceFiles': {
        workspaceFiles = Array.isArray(message.files) ? message.files : [];
        workspaceRoot = message.root || '';
        if (document.activeElement === promptInput) updateMentionMenu();
        break;
      }
      case 'atlasComposer': useAtlasFeature(message.feature); break;
      case 'slashCommands': {
        slashCommands = Array.isArray(message.commands) ? message.commands : [];
        publishAtlasCatalog();
        if (document.activeElement === promptInput) updateSlashMenu();
        break;
      }
      case 'upstream_error': {
        if (isCompacting && activeCompactDivider) activeCompactDivider.dataset.failed = 'true';
        appendUpstreamErrorCard({ agent: message.agent, detail: message.detail || '', kind: message.kind, account: message.account, url: message.url, replaceReply: Boolean(message.replaceReply) });
        if (LIMIT_RE.test(message.detail || '')) limitHitThisTurn = true;
        break;
      }
      case 'unrendered': {
        appendUnrenderedFlag(message);
        break;
      }
      case 'binariesLocated': {
        resolveBinaryCards(message.results);
        break;
      }
      case 'approval_required': {
        appendApprovalCard(message);
        break;
      }
      case 'turn_complete': {
        if (Number.isFinite(message.chatCostUsd)) renderChatCost(message.chatCostUsd); // every turn, compactions too: the same chat goes on
        settleAgents(Boolean(message.interrupted));
        if (awaitingInterruptAck) { awaitingInterruptAck = false; isCompacting = false; break; } // already closed out by Stop / Steer Now
        const completedCompaction = isCompacting;
        if (completedCompaction) finishCompactDivider(message.interrupted ? 'interrupted' : 'complete');
        isCompacting = false;
        // Anything still unanswered can't be answered any more.
        for (const [id, card] of pendingCards) { if (card.dataset.deferred === 'true') continue; settleCard(card, 'Turn ended', 'denied'); pendingCards.delete(id); }
        if (!completedCompaction) {
          document.querySelectorAll('.tool-card.is-running').forEach((card) => {
            finishToolCard(card, { output: rawToolOutput(card) });
            if (message.interrupted) card.classList.add('is-cancelled');
          });
          foldThought({ immediate: true });
          if (message.interrupted) appendInterruptedPill(); // interrupted host-side (a voice turn)
          endAssistantTurn(undefined);
          settleLiveImageGens(Boolean(message.interrupted));
          collapseTurn(turnAnchor, Date.now() - turnStartedAt);
        } else resetThought();
        turnAnchor = null;
        setBusy(false);
        break;
      }
      case 'routing': {
        awaitingInterruptAck = false; // the new turn has started; nothing older can still arrive
        turnRoutedAgent = message.agentId || null;
        pendingEl.dataset.agent = message.agentId || '';
        if (currentTurnEl) currentTurnEl.dataset.agent = message.agentId || '';
        turnModelLabel = message.modelLabel || null;
        turnRoleName = message.roleName || null;
        if (!isCompacting && !message.compact && currentTurnEl?.isConnected && turnRoutedAgent) ensureTurnRole(turnRoutedAgent, turnModelLabel, turnRoleName);
        resetThought();
        setBusy(true);
        break;
      }
      // The launcher's dock points at these two popups.
      // Each one toggles: the same button again closes it, another one switches to its popup.
      case 'openQueue':
        if (!queueModal.el.hidden) closeModal(queueModal.el);
        else { queuePinned = true; renderQueue(); openModal(queueModal); }
        break;
      case 'openHistory': if (toggleModal(historyModal)) vscode.postMessage({ type: 'requestHistory' }); break;
      case 'openBranchTree': openBranchTree(message.chatId || currentChatId); break;
      case 'openSettings':
        if (message.tab === 'loops') { openLoops(); break; } // older commands still reach the moved popup
        if (message.updateAll) {
          openModal(settingsModal);
          chatSettings.showTab('accounts');
          settingsModal.el.querySelector('.fs-modal-body').scrollTop = 0;
          vscode.postMessage({ type: 'requestFleet' });
          vscode.postMessage({ type: 'updateAllClis' });
        } else if (message.tab) {
          // Asked for by tab (a command): open it, never toggle it shut.
          if (settingsModal.el.hidden) openModal(settingsModal);
          vscode.postMessage({ type: 'requestFleet' });
          chatSettings.showTab(message.tab);
        } else if (toggleModal(settingsModal)) {
          vscode.postMessage({ type: 'requestFleet' });
        }
        break;
      case 'routingMode': setRoutingMode(message.mode, message.connected); break;
      case 'fleet': chatSettings.fleet(message); cliSetup.preferences(message.services); receivePermission({ mode: message.services?.permissionMode }); break;
      case 'permission': receivePermission(message); break;
      case 'apiValue': chatSettings.apiValue(message); break;
      case 'voice': chatSettings.voice(message.voice); break;
      case 'toolPrefs': TOOL_PREFS.openFailed = message.openFailed === true; break;
      case 'detailLevel': applyDetailLevel(message.level, { persist: false }); break;
      case 'mediaVolume': applyMediaVolume(message.volume, { persist: false }); break;
      case 'resets': chatSettings.resets(message); break;
      case 'micDevices': chatSettings.micDevices(message.devices, message.automatic); break;
      case 'projectIcons': chatSettings.projectIcons(message.projects); break;
      case 'openSharedSkill':
        if (settingsModal.el.hidden) openModal(settingsModal);
        chatSettings.showTab('skills');
        chatSettings.prefillSharedSkill(message.input);
        break;
      case 'skillImportResult': chatSettings.skillImportResult(message); break;
      case 'skills': {
        plusCatalog = {
          favorites: Array.isArray(message.favorites) ? message.favorites : [],
          skills: Array.isArray(message.skills) ? message.skills : [],
          extensions: message.extensions || { mcps: [], plugins: [] },
        };
        plusCatalogLoaded = true;
        syncAutoSkillChips(plusCatalog.skills);
        if (message.renamedSkills && typeof message.renamedSkills === 'object' && selectedSkills.length) {
          const next = [...new Set(selectedSkills.map((name) => message.renamedSkills[name] || name))];
          if (JSON.stringify(next) !== JSON.stringify(selectedSkills)) {
            selectedSkills = next;
            renderAttachments();
            renderComposerState();
          }
        }
        publishAtlasCatalog();
        consumeSkillShortcut();
        applyComposerLayout(); // pinned skills take their icons and deleted skills disappear
        if (plusMenuOpen()) { renderPlusMenu(); placePlusMenu(); }
        chatSettings.skills(message);
        break;
      }
      case 'composerLayout': receiveComposerLayout(message.layout); break;
      case 'queueHeight': receiveQueueHeight(message.height); break;
      case 'queueCompressPreview': {
        if (!qcState || (message.requestId && message.requestId !== qcState.requestId)) break;
        qcState.loading = false;
        if (message.error) {
          qcState.error = message.error;
        } else {
          qcState.error = '';
          qcState.mode = message.mode || qcState.mode;
          qcState.provider = message.provider || '';
          qcState.beforeCount = Number.isFinite(message.beforeCount) ? message.beforeCount : turnQueue.length;
          qcState.note = message.note || '';
          qcState.skipped = Array.isArray(message.skipped) ? message.skipped : [];
          qcState.queue = message.queue;
          qcState.reveal = true;
          qcState.groups = (Array.isArray(message.groups) ? message.groups : []).map((g) => ({
            ...g,
            originalText: g.text || '',
            included: true,
            tightened: false,
            tightening: false,
          }));
        }
        renderQueueCompressModal();
        break;
      }
      case 'queueTightenResult': {
        if (!qcState || (message.requestId && message.requestId !== qcState.requestId)) break;
        const group = qcState.groups?.[message.groupIndex];
        if (!group) break;
        group.tightening = false;
        if (message.error) {
          showToast(message.error, { error: true });
        } else if (typeof message.text === 'string' && message.text.trim()) {
          group.text = message.text;
          group.tightened = true;
        }
        renderQueueCompressModal();
        break;
      }
      case 'queueCombineApplied': {
        const state = qcState?.requestId === message.requestId ? qcState : null;
        if (!state && !(message.autoGrouped && message.ok)) break;
        if (state) state.applying = false;
        if (!message.ok) {
          showToast(message.error || 'Could not combine prompts.', { error: true });
          renderQueueCompressModal();
          break;
        }
        const chatId = message.chatId || currentChatId;
        deletedQueueStack.push({
          kind: 'combineBatch',
          chatId,
          beforeTurns: message.beforeTurns || [],
          beforeOrder: message.beforeOrder || [],
          afterIds: message.afterIds || [],
          afterRevision: message.afterRevision,
        });
        if (deletedQueueStack.length > MAX_QUEUE_UNDO) deletedQueueStack.shift();
        if (chatId !== currentChatId) break;
        clearQueueSelection();
        const auto = message.autoGrouped || state?.mode === 'auto';
        if (state) {
          if (auto) state.autoPaused = false;
          closeModal(queueCompressModal.el);
        }
        renderTurnQueue();
        showToast(auto
          ? `Grouped ${message.beforeCount} → ${message.afterCount} prompts. Queue paused. Undo or Resume when ready.`
          : `Combined ${message.beforeCount} → ${message.afterCount} prompts · Ctrl+Z to undo`);
        break;
      }
      case 'queueBatchRestored':
        if (message.chatId === currentChatId) showToast(message.ok ? 'Original prompts restored' : (message.error || 'Could not undo grouping.'), { error: !message.ok });
        break;
      case 'combinedOutcome': {
        const target = lastEndedAssistantBubble || [...transcriptEl.querySelectorAll('.msg.assistant')].pop();
        if (target && message.outcome?.items?.length) appendCombinedOutcomeBar(target, message.outcome);
        break;
      }
      case 'skillIconGenerated': chatSettings.skillIconGenerated(message); break;
      case 'voiceDictionary': chatSettings.voiceDictionary(message); break;
      case 'groqResult': chatSettings.groqResult(message); break;
      case 'localTextModelResult': chatSettings.localTextModelResult(message); break;
      case 'localDecision': chatSettings.localDecision(message); break;
      case 'settingsFileResult': chatSettings.settingsFileResult(message); break;
      case 'repairResult': chatSettings.repairResult(message); break;
      case 'routingResult': chatSettings.routingResult(message); break;
      case 'openLoops': openLoops(); break;
      case 'investigationsResult': case 'investigationsState': investigations.message(message); break;
      case 'cliStatus': chatSettings.cliStatus(message); receivePermission({ models: message.modelSettings || {} }); break;
      case 'loginWaiting': {
        // A browser sign-in is waiting for its code: show the field, on the setup step when that is open, else in Settings >
        // General (opened when the sign-in was started from the rail or a chat's banner), scrolled to and focused.
        const inSetup = !cliSetupModal.el.hidden;
        if (!inSetup) { if (settingsModal.el.hidden) openModal(settingsModal); chatSettings.showTab('general'); vscode.postMessage({ type: 'requestFleet' }); }
        let tries = 0;
        const reveal = () => {
          const field = (inSetup ? cliSetupModal.el : settingsModal.el).querySelector('.cs-login .cs-login-code');
          if (!field) { if (++tries < 20) setTimeout(reveal, 100); return; }
          field.scrollIntoView({ block: 'center', behavior: REDUCED_MOTION.matches ? 'auto' : 'smooth' });
          field.focus({ preventScroll: true });
        };
        reveal();
        break;
      }
      case 'cliConnections':
        chatSettings.cliConnections(message);
        cliSetup.update(message);
        if (message.setupNeeded && !cliSetupSeen) { cliSetupSeen = true; openModal(cliSetupModal); cliSetup.show(); vscode.postMessage({ type: 'requestFleet' }); }
        break;
      case 'modelPrompts': modelPromptIds = new Set(message.models || []); break;
      // Settings and the picker share discovered names. A restored chat keeps
      // its exact model even when that model is not currently favorited.
      case 'modelCatalog':
        window.MODEL_CATALOG = message.catalog;
        MODEL_OPTIONS.splice(1, MODEL_OPTIONS.length, ...message.catalog); // the menu re-renders each time it opens
        availableModels = message.available || [];
        selectModel(pendingModelId || activeModelId, { notifyExtension: Boolean(pendingModelId && optionFor(pendingModelId)) });
        // Its CLI was removed or turned unavailable (plan ended, credits out): Auto instead of a model that can no longer be used.
        if (pendingModelId && availableModels.length && !optionFor(pendingModelId)) selectModel('auto');
        if (menuOpen()) renderModelMenu();
        if (!queueStrip.querySelector('.is-dragging')) renderTurnQueue();
        break;
      case 'schedulerQueue': {
        schedulerQueueLoaded = true;
        chatLoadingQueueCount = 0;
        schedulerTasks = Array.isArray(message.queue) ? message.queue : [];
        overlayModelPicks();
        for (const button of transcriptEl.querySelectorAll('.continue-at-reset')) if (hasQueuedContinue(button.dataset.resetAgent)) button.remove();
        renderQueueButton();
        if (!queueStrip.querySelector('.is-dragging')) renderTurnQueue();
        renderComposerState();
        if (!queueModal.el.hidden && !queueModal.el.querySelector('textarea, .is-dragging')) renderQueue();
        break;
      }
      // A turn that didn't come from this composer (a scheduled prompt, Remote Control): your bubble.
      case 'undoOffer': offerUndo(Number(message.count) || 0, message.diff); break;
      case 'turnFileHunks': renderTurnFileHunks(message); break;
      case 'planReviewOffer': offerPlanReview(); break;
      case 'droid': playDroid(message.kind); break;
      case 'verifyInfo': verifyCommand = message.command || ''; renderVerify(); break;
      case 'promptReaction': {
        const group = transcriptEl.querySelector(`.msg-group-user[data-user-index="${Number(message.userIndex)}"]`);
        setPromptReaction(group, message.reaction, { animate: true });
        break;
      }
      case 'userMessage': {
        if (/^\s*continue\s*[.!]?\s*$/i.test(message.text || '')) {
          continueSentAfterLimit = true;
          transcriptEl.querySelectorAll('.continue-at-reset').forEach(button => button.remove());
        }
        appendUserMessage(message.text || '', message.at || undefined, message.files || [], { scheduled: message.scheduled, clientTurnId: message.clientTurnId, background: isBackgroundPrompt(message), contextHandoff: message.contextHandoff, autoSkill: message.autoSkill });
        break;
      }
      case 'taskScheduled': {
        pendingScheduleLabel = null;
        pendingScheduleWhen = '';
        renderScheduleTime();
        pulseQueueSaved();
        break;
      }
      case 'scheduleTaskFailed': {
        for (const button of transcriptEl.querySelectorAll('.continue-at-reset')) {
          button.disabled = false;
          button.querySelector('span').textContent = `Continue when ${AGENT_LABELS[button.dataset.resetAgent]} resets`;
        }
        showToast(message.error || 'Could not schedule task.', { error: true });
        break;
      }
      case 'gitTreeData':
      case 'gitCommitChanges':
      case 'gitTreeError':
        gitTree?.onMessage(message);
        break;
      default:
        break;
    }
  });

  // Skeleton rows for a queue that is still loading; drawn here because renderTurnQueue needs state declared further down.
  if (loadingQueueCount() > 0) renderTurnQueue();
  window.CLANKER_UI_INITIALIZED = true;
  vscode.postMessage({ type: 'chatReady' });
  vscode.postMessage({ type: 'requestQuotas' });
  vscode.postMessage({ type: 'requestProject' });
  vscode.postMessage({ type: 'requestCliConnections' });
})();
