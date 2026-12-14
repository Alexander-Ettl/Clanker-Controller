/* Onshape-style Versions & History (Conversation + Git Branch Tree) webview controller. */
(() => {
  'use strict';

  const LANE_SPACING = 15;
  const LANE_OFFSET = 12;
  const LANE_COLORS = [
    'var(--gt-l0)', 'var(--gt-l1)', 'var(--gt-l2)', 'var(--gt-l3)',
    'var(--gt-l4)', 'var(--gt-l5)', 'var(--gt-l6)', 'var(--gt-l7)',
  ];
  const SVG_NS = 'http://www.w3.org/2000/svg';

  const laneColor = (index) => LANE_COLORS[Math.abs(Number(index) || 0) % LANE_COLORS.length];
  const laneX = (lane) => LANE_OFFSET + lane * LANE_SPACING;

  function svgEl(tag, attrs = {}) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    return el;
  }

  function formatWhen(ms) {
    if (!ms) return '';
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return '';
    const now = new Date();
    const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    if (sameDay) return `${time} Today`;
    const date = d.toLocaleDateString([], { month: 'short', day: 'numeric' });
    return `${time} ${date}`;
  }

  function chevronSvg() {
    const svg = svgEl('svg', { class: 'gt-chev', viewBox: '0 0 12 12', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' });
    svg.appendChild(svgEl('path', { d: 'M4.25 2.5 7.75 6l-3.5 3.5' }));
    return svg;
  }

  function worktreeIconSvg() {
    const svg = svgEl('svg', { class: 'gt-wt-ico', viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'aria-hidden': 'true' });
    svg.appendChild(svgEl('circle', { cx: '4.5', cy: '3.5', r: '1.6' }));
    svg.appendChild(svgEl('circle', { cx: '4.5', cy: '12.5', r: '1.6' }));
    svg.appendChild(svgEl('circle', { cx: '11.5', cy: '6', r: '1.6' }));
    svg.appendChild(svgEl('path', { d: 'M4.5 5.1v5.8M11.5 7.6c0 2.6-3 2.2-7 3.6' }));
    return svg;
  }

  function drawRowSvg({ lane, colorIndex, inEdges = [], outEdges = [], passingLanes = [], kind = 'commit', rowHeight = 44, maxLane = 0 }) {
    const width = Math.max(44, LANE_OFFSET * 2 + maxLane * LANE_SPACING);
    const midY = rowHeight / 2;
    const svg = svgEl('svg', { class: 'gt-svg', viewBox: `0 0 ${width} ${rowHeight}`, preserveAspectRatio: 'xMinYMid meet', 'aria-hidden': 'true' });

    // 1. Passing vertical rails
    for (const p of passingLanes) {
      const x = laneX(p.lane);
      svg.appendChild(svgEl('path', {
        d: `M ${x} 0 L ${x} ${rowHeight}`,
        fill: 'none', stroke: laneColor(p.colorIndex), 'stroke-width': '2', 'stroke-linecap': 'round',
      }));
    }

    // 2. Incoming edges from row above to this node
    for (const edge of inEdges) {
      const x1 = laneX(edge.fromLane);
      const x2 = laneX(edge.toLane);
      const d = x1 === x2
        ? `M ${x1} 0 L ${x2} ${midY}`
        : `M ${x1} 0 C ${x1} ${midY * 0.6}, ${x2} ${midY * 0.4}, ${x2} ${midY}`;
      svg.appendChild(svgEl('path', {
        d, fill: 'none', stroke: laneColor(edge.colorIndex), 'stroke-width': '2', 'stroke-linecap': 'round',
      }));
    }

    // 3. Outgoing edges from this node to parent(s) below
    for (const edge of outEdges) {
      const x1 = laneX(edge.fromLane);
      const x2 = laneX(edge.toLane);
      const d = x1 === x2
        ? `M ${x1} ${midY} L ${x2} ${rowHeight}`
        : `M ${x1} ${midY} C ${x1} ${midY + (rowHeight - midY) * 0.55}, ${x2} ${midY + (rowHeight - midY) * 0.45}, ${x2} ${rowHeight}`;
      svg.appendChild(svgEl('path', {
        d, fill: 'none', stroke: laneColor(edge.colorIndex), 'stroke-width': '2', 'stroke-linecap': 'round',
      }));
    }

    // 4. Node glyph (Onshape taxonomy: hollow circle for HEAD / branch tips, filled dot for commits, dashed ring for WIP)
    const cx = laneX(lane);
    const stroke = laneColor(colorIndex);
    if (kind === 'wip') {
      svg.appendChild(svgEl('circle', {
        cx, cy: midY, r: '5', fill: 'var(--gt-node-fill)', stroke, 'stroke-width': '2', 'stroke-dasharray': '2.5 2',
      }));
    } else if (kind === 'tip' || kind === 'chat-active') {
      svg.appendChild(svgEl('circle', {
        cx, cy: midY, r: '4.75', fill: 'var(--gt-node-fill)', stroke, 'stroke-width': '2.25',
      }));
    } else {
      svg.appendChild(svgEl('circle', {
        cx, cy: midY, r: '4', fill: stroke,
      }));
    }

    return svg;
  }

  /** Computes simple multi-lane layout for Chats-only mode using `forkedFrom`. */
  function layoutChatTree(chats) {
    const sorted = [...(chats || [])].sort((a, b) => (Date.parse(b.updatedAt || '') || 0) - (Date.parse(a.updatedAt || '') || 0));
    const byId = new Map(sorted.map((c) => [c.id, c]));
    const lanes = [];
    const laneColors = [];
    let nextColor = 1;
    let maxLane = 0;

    const findFree = () => {
      for (let i = 0; i < lanes.length; i++) if (lanes[i] === null) return i;
      lanes.push(null);
      laneColors.push(0);
      return lanes.length - 1;
    };

    const rows = sorted.map((chat, rowIdx) => {
      const incoming = [];
      for (let i = 0; i < lanes.length; i++) if (lanes[i] === chat.id) incoming.push({ lane: i, colorIndex: laneColors[i] });
      let lane;
      let colorIndex;
      if (incoming.length) {
        lane = incoming[0].lane;
        colorIndex = incoming[0].colorIndex;
      } else {
        lane = findFree();
        colorIndex = lane === 0 ? 0 : nextColor++;
        laneColors[lane] = colorIndex;
      }
      const passingLanes = [];
      for (let i = 0; i < lanes.length; i++) {
        if (lanes[i] && lanes[i] !== chat.id && i !== lane) passingLanes.push({ lane: i, colorIndex: laneColors[i] });
      }
      const inEdges = incoming.map((s) => {
        if (s.lane !== lane) { lanes[s.lane] = null; laneColors[s.lane] = 0; }
        return { fromLane: s.lane, toLane: lane, colorIndex: s.colorIndex };
      });
      if (!inEdges.length && chat.mergedInto && byId.has(chat.mergedInto)) {
        const mergeLane = lanes.indexOf(chat.mergedInto);
        inEdges.push({ fromLane: mergeLane >= 0 ? mergeLane : 0, toLane: lane, colorIndex });
      }
      const referencedBelow = sorted.slice(rowIdx + 1).some((c) => c.mergedInto === chat.id || c.forkedFrom === chat.id);
      if (referencedBelow) {
        lanes[lane] = chat.id;
        laneColors[lane] = colorIndex;
      } else {
        lanes[lane] = null;
      }
      const outEdges = [];
      if (referencedBelow) {
        outEdges.push({ fromLane: lane, toLane: lane, colorIndex });
      }
      if (chat.forkedFrom && byId.has(chat.forkedFrom)) {
        const existing = lanes.indexOf(chat.forkedFrom);
        const target = existing >= 0 ? existing : lane;
        const edgeColor = existing >= 0 ? colorIndex : colorIndex;
        if (existing < 0) { lanes[target] = chat.forkedFrom; laneColors[target] = colorIndex; }
        outEdges.push({ fromLane: lane, toLane: target, colorIndex: edgeColor });
      }
      while (lanes.length > 0 && lanes[lanes.length - 1] === null) { lanes.pop(); laneColors.pop(); }
      maxLane = Math.max(maxLane, lane, ...passingLanes.map((l) => l.lane), ...inEdges.map((e) => Math.max(e.fromLane, e.toLane)), ...outEdges.map((e) => Math.max(e.fromLane, e.toLane)));
      return { chat, lane, colorIndex, inEdges, outEdges, passingLanes };
    });
    return { rows, maxLane };
  }

  function drawRailContinuationSvg(rails, maxLane) {
    const width = Math.max(44, LANE_OFFSET * 2 + maxLane * LANE_SPACING);
    const svg = svgEl('svg', { class: 'gt-svg', viewBox: `0 0 ${width} 100`, preserveAspectRatio: 'none', 'aria-hidden': 'true' });
    const seen = new Set();
    for (const r of rails || []) {
      if (seen.has(r.lane)) continue;
      seen.add(r.lane);
      const x = laneX(r.lane);
      svg.appendChild(svgEl('path', {
        d: `M ${x} 0 L ${x} 100`,
        fill: 'none', stroke: laneColor(r.colorIndex), 'stroke-width': '2', 'vector-effect': 'non-scaling-stroke',
      }));
    }
    return svg;
  }

  /** Returns the set of chat IDs belonging to `focusId`'s connected fork family. */
  function familyIdsFor(chats, focusId) {
    const list = Array.isArray(chats) ? chats : [];
    if (!focusId || !list.length) return new Set();
    const byId = new Map(list.map((c) => [c.id, c]));
    if (!byId.has(focusId)) return new Set();
    const rootOf = (id) => {
      let cur = id;
      const seen = new Set();
      while (cur && !seen.has(cur)) {
        seen.add(cur);
        const item = byId.get(cur);
        if (!item?.forkedFrom || !byId.has(item.forkedFrom)) break;
        cur = item.forkedFrom;
      }
      return cur;
    };
    const targetRoot = rootOf(focusId);
    const out = new Set();
    for (const c of list) if (rootOf(c.id) === targetRoot) out.add(c.id);
    return out;
  }

  interface GitTreeState {
    tab: string;
    focusChatId: string | null;
    query: string;
    data: any;
    loading: boolean;
    error: string;
    composerMode: 'commit' | 'branch' | null;
    composerRef: string;
    expandedChanges: Map<string, { loading: boolean; files: any[] }>;
    showMergedWorktrees: boolean;
    skip: number;
    limit?: number;
  }

  interface GitTreeShowOptions {
    tab?: string;
    focusChatId?: string | null;
  }

  window.initGitTree = function initGitTree({ vscode, root, onClose, onSummary }) {
    const state: GitTreeState = {
      tab: 'all', // 'family' | 'all' | 'active' | 'chats'
      focusChatId: null,
      query: '',
      data: null,
      loading: false,
      error: '',
      composerMode: null, // null | 'commit' | 'branch'
      composerRef: 'HEAD',
      expandedChanges: new Map(), // sha|'wip' -> { loading, files }
      showMergedWorktrees: false,
      skip: 0,
    };

    const isCleanMergedWorktree = (w) => Boolean(w && w.merged && !w.isCurrentCheckout && w.dirtyCount === 0 && !w.missing);

    const wrap = document.createElement('div');
    wrap.className = 'gt-root';

    const bar = document.createElement('div');
    bar.className = 'gt-bar';

    const tabsEl = document.createElement('div');
    tabsEl.className = 'gt-tabs';
    tabsEl.setAttribute('role', 'tablist');
    const tabDefs = [
      ['family', 'This chat'],
      ['all', 'All branches'],
      ['active', 'Active branch'],
      ['chats', 'Chats'],
    ];
    const tabButtons = new Map();
    for (const [id, label] of tabDefs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'gt-tab';
      btn.role = 'tab';
      btn.textContent = label;
      btn.addEventListener('click', () => {
        if (state.tab === id) return;
        state.tab = id;
        state.skip = 0;
        syncTabs();
        if (id === 'chats' || id === 'family') render();
        else requestData({ skip: 0 });
      });
      tabButtons.set(id, btn);
      tabsEl.appendChild(btn);
    }

    const barActions = document.createElement('div');
    barActions.className = 'gt-bar-actions';

    const commitToggleBtn = document.createElement('button');
    commitToggleBtn.type = 'button';
    commitToggleBtn.className = 'gt-btn is-primary';
    commitToggleBtn.innerHTML = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="8" cy="8" r="2.6"/><path d="M8 1.5v3.9M8 10.6v3.9"/></svg><span>Commit</span>`;
    commitToggleBtn.addEventListener('click', () => openComposer(state.composerMode === 'commit' ? null : 'commit'));

    const branchToggleBtn = document.createElement('button');
    branchToggleBtn.type = 'button';
    branchToggleBtn.className = 'gt-btn';
    branchToggleBtn.innerHTML = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="4.5" cy="3.5" r="1.75"/><circle cx="4.5" cy="12.5" r="1.75"/><circle cx="11.5" cy="6.5" r="1.75"/><path d="M4.5 5.25v5.5M4.5 10.75c0-2.5 7-1.2 7-2.5"/></svg><span>New branch</span>`;
    branchToggleBtn.addEventListener('click', () => openComposer(state.composerMode === 'branch' ? null : 'branch', 'HEAD'));

    const refreshBtn = document.createElement('button');
    refreshBtn.type = 'button';
    refreshBtn.className = 'gt-btn gt-btn-icon';
    refreshBtn.title = 'Refresh tree';
    refreshBtn.setAttribute('aria-label', 'Refresh tree');
    refreshBtn.innerHTML = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M13 8a5 5 0 1 1-1.3-3.4L13 6M13 2.5V6H9.5"/></svg>`;
    refreshBtn.addEventListener('click', () => requestData({ skip: 0 }));

    barActions.append(commitToggleBtn, branchToggleBtn, refreshBtn);
    bar.append(tabsEl, barActions);

    const searchWrap = document.createElement('div');
    searchWrap.className = 'gt-search-wrap';
    searchWrap.innerHTML = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/></svg>`;
    const searchInput = document.createElement('input');
    searchInput.type = 'search';
    searchInput.className = 'gt-search';
    searchInput.placeholder = 'Search commits, branches, or chats…';
    searchInput.addEventListener('input', () => { state.query = searchInput.value.trim().toLowerCase(); render(); });
    searchWrap.appendChild(searchInput);

    const composerEl = document.createElement('div');
    composerEl.className = 'gt-composer';
    composerEl.hidden = true;

    const bannerEl = document.createElement('div');
    bannerEl.className = 'gt-banner';
    bannerEl.hidden = true;

    const colHead = document.createElement('div');
    colHead.className = 'gt-col-head';
    colHead.innerHTML = `<span>Graph</span><span>Name</span><span>Modified</span>`;

    const listEl = document.createElement('div');
    listEl.className = 'gt-list';

    wrap.append(bar, searchWrap, composerEl, bannerEl, colHead, listEl);
    root.appendChild(wrap);

    function syncTabs() {
      for (const [id, btn] of tabButtons) {
        const active = state.tab === id;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-selected', String(active));
      }
    }

    function openComposer(mode, ref = 'HEAD') {
      state.composerMode = mode;
      state.composerRef = ref || 'HEAD';
      composerEl.replaceChildren();
      if (!mode) { composerEl.hidden = true; return; }
      composerEl.hidden = false;

      const head = document.createElement('div');
      head.className = 'gt-composer-head';
      const title = document.createElement('span');
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'gt-mini-btn';
      closeBtn.textContent = 'Cancel';
      closeBtn.addEventListener('click', () => openComposer(null));
      head.append(title, closeBtn);

      const row = document.createElement('div');
      row.className = 'gt-composer-row';
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'gt-input';

      const submitBtn = document.createElement('button');
      submitBtn.type = 'button';
      submitBtn.className = 'gt-btn is-primary';

      if (mode === 'commit') {
        const dirtyCount = state.data?.dirtyFiles?.length || 0;
        title.textContent = `Create commit (version) on ${state.data?.headBranch || 'HEAD'} · ${dirtyCount} change${dirtyCount === 1 ? '' : 's'}`;
        input.placeholder = 'Describe this version / commit…';
        submitBtn.textContent = 'Commit';

        const stageLabel = document.createElement('label');
        stageLabel.className = 'gt-check';
        const stageCb = document.createElement('input');
        stageCb.type = 'checkbox';
        stageCb.checked = true;
        stageLabel.append(stageCb, document.createTextNode('Stage all changes'));

        const runCommit = () => {
          const message = input.value.trim();
          if (!message) { input.focus(); return; }
          vscode.postMessage({ type: 'gitTreeAction', action: 'commit', message, stageAll: stageCb.checked });
          openComposer(null);
        };
        submitBtn.addEventListener('click', runCommit);
        input.addEventListener('keydown', (e) => { if (e.key === 'Enter') runCommit(); else if (e.key === 'Escape') openComposer(null); });
        row.append(input, stageLabel, submitBtn);
      } else {
        const shortRef = ref === 'HEAD' ? (state.data?.headBranch || 'HEAD') : String(ref).slice(0, 7);
        title.textContent = `New branch from ${shortRef}`;
        input.placeholder = 'feature/my-branch';
        submitBtn.textContent = 'Create';

        const wtLabel = document.createElement('label');
        wtLabel.className = 'gt-check';
        const wtCb = document.createElement('input');
        wtCb.type = 'checkbox';
        wtCb.checked = false;
        wtLabel.append(wtCb, document.createTextNode('Isolated worktree'));

        const runBranch = () => {
          const name = input.value.trim();
          if (!name) { input.focus(); return; }
          vscode.postMessage({
            type: 'gitTreeAction',
            action: wtCb.checked ? 'createWorktree' : 'createBranch',
            name,
            startPoint: state.composerRef,
            checkout: true,
          });
          openComposer(null);
        };
        submitBtn.addEventListener('click', runBranch);
        input.addEventListener('keydown', (e) => { if (e.key === 'Enter') runBranch(); else if (e.key === 'Escape') openComposer(null); });
        row.append(input, wtLabel, submitBtn);
      }

      composerEl.append(head, row);
      setTimeout(() => input.focus(), 0);
    }

    function requestData({ limit = 250 }: { limit?: number; skip?: number } = {}) {
      state.loading = true;
      state.error = '';
      state.limit = limit;
      if (!state.data) render();
      vscode.postMessage({
        type: 'requestGitTree',
        branchFilter: state.tab === 'active' ? 'active' : 'all',
        limit,
        ...(state.focusChatId ? { focusChatId: state.focusChatId } : {}),
      });
    }

    function renderChangesList(key, files, sha, rails = [], maxLane = 0) {
      const container = document.createElement('div');
      container.className = 'gt-changes-list';
      const spacer = document.createElement('div');
      spacer.className = 'gt-changes-rail';
      if (rails.length) spacer.appendChild(drawRailContinuationSvg(rails, maxLane));
      const body = document.createElement('div');
      body.className = 'gt-changes-body';

      const entry = state.expandedChanges.get(key);
      if (entry?.loading) {
        body.textContent = 'Loading changes…';
      } else if (!files?.length) {
        body.textContent = 'No changed files.';
      } else {
        for (const f of files) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'gt-file-row';
          const code = (f.status || 'M')[0].toUpperCase();
          const badge = document.createElement('span');
          badge.className = `gt-file-stat is-${code}`;
          badge.textContent = code;
          const filePath = document.createElement('span');
          filePath.className = 'gt-file-path';
          filePath.textContent = f.path;
          btn.append(badge, filePath);
          if (f.add != null || f.del != null) {
            const delta = document.createElement('span');
            delta.className = 'gt-file-delta';
            if (f.add) delta.innerHTML += `<span class="add">+${f.add}</span>`;
            if (f.del) delta.innerHTML += `<span class="del">-${f.del}</span>`;
            btn.appendChild(delta);
          }
          btn.addEventListener('click', () => {
            vscode.postMessage({ type: 'gitTreeAction', action: 'openDiff', sha: sha || null, file: f.path, status: code });
          });
          body.appendChild(btn);
        }
      }
      container.append(spacer, body);
      return container;
    }

    function getFamilyChats(data) {
      const all = data?.chats || [];
      const focusId = state.focusChatId || data?.focusChatId || all.find((c) => c.active)?.id || null;
      const ids = Array.isArray(data?.familyChatIds) && data.familyChatIds.length
        ? new Set(data.familyChatIds)
        : familyIdsFor(all, focusId);
      return ids.size ? all.filter((c) => ids.has(c.id)) : [];
    }

    function renderChatsMode(data, { familyOnly = false } = {}) {
      const q = state.query;
      const base = familyOnly ? getFamilyChats(data) : (data?.chats || []);
      const chats = base.filter((c) => {
        if (!q) return true;
        return `${c.title} ${c.gitBranch || ''} ${c.worktreeBranch || ''}`.toLowerCase().includes(q);
      });
      if (!chats.length) {
        const empty = document.createElement('div');
        empty.className = 'gt-empty';
        empty.textContent = q ? 'No matching chats.' : (familyOnly ? 'This chat has no other branches yet.' : 'No chats in this project yet.');
        listEl.appendChild(empty);
        return;
      }
      const { rows, maxLane } = layoutChatTree(chats);
      const byId = new Map(chats.map((c) => [c.id, c]));
      const multiBranch = chats.length > 1;
      const graphW = Math.max(54, LANE_OFFSET * 2 + maxLane * LANE_SPACING + 8);
      wrap.style.setProperty('--gt-graph-w', `${graphW}px`);

      for (const item of rows) {
        const { chat, lane, colorIndex, inEdges, outEdges, passingLanes } = item;
        const rowWrap = document.createElement('div');
        rowWrap.className = `gt-row-wrap${chat.active ? ' is-active' : ''}${chat.mergedInto ? ' is-merged' : ''}`;

        const row = document.createElement('div');
        row.className = 'gt-row';

        const graphCell = document.createElement('div');
        graphCell.className = 'gt-graph-cell';
        graphCell.appendChild(drawRowSvg({
          lane, colorIndex, inEdges, outEdges, passingLanes,
          kind: chat.active ? 'chat-active' : 'commit',
          maxLane,
        }));

        const main = document.createElement('div');
        main.className = 'gt-main';
        const titleLine = document.createElement('div');
        titleLine.className = 'gt-title-line';

        const isFamilyRoot = familyOnly && multiBranch && (!chat.forkedFrom || !byId.has(chat.forkedFrom));
        if (isFamilyRoot) {
          const rootPill = document.createElement('span');
          rootPill.className = 'gt-pill';
          rootPill.style.setProperty('--gt-lane-color', laneColor(colorIndex));
          rootPill.textContent = 'Main';
          titleLine.appendChild(rootPill);
        } else if (chat.worktreeBranch || (!familyOnly && chat.gitBranch)) {
          const pill = document.createElement('span');
          pill.className = 'gt-pill';
          pill.style.setProperty('--gt-lane-color', laneColor(colorIndex));
          pill.textContent = chat.worktreeBranch || chat.gitBranch;
          titleLine.appendChild(pill);
        }

        const subj = document.createElement('span');
        subj.className = 'gt-subject';
        subj.textContent = chat.title;
        titleLine.appendChild(subj);

        if (chat.active) {
          const cur = document.createElement('span');
          cur.className = 'gt-sha gt-current-tag';
          cur.textContent = 'current';
          titleLine.appendChild(cur);
        }

        if (chat.mergedInto) {
          const sha = document.createElement('span');
          sha.className = 'gt-sha gt-merged-tag';
          sha.textContent = 'merged';
          titleLine.appendChild(sha);
        } else if (chat.forkedFrom) {
          const sha = document.createElement('span');
          sha.className = 'gt-sha';
          sha.textContent = Number.isInteger(chat.forkedAtIndex) ? `fork · turn #${chat.forkedAtIndex + 1}` : 'fork';
          titleLine.appendChild(sha);
        }

        const subLine = document.createElement('div');
        subLine.className = 'gt-sub-line';
        const actions = document.createElement('div');
        actions.className = 'gt-row-actions';

        if (!chat.active) {
          const openBtn = document.createElement('button');
          openBtn.type = 'button';
          openBtn.className = 'gt-mini-btn is-accent';
          openBtn.textContent = 'Open';
          openBtn.addEventListener('click', () => { vscode.postMessage({ type: 'restoreChat', id: chat.id }); onClose?.(); });
          actions.appendChild(openBtn);
        }
        const forkBtn = document.createElement('button');
        forkBtn.type = 'button';
        forkBtn.className = 'gt-mini-btn';
        forkBtn.textContent = 'Fork chat';
        forkBtn.addEventListener('click', () => { vscode.postMessage({ type: 'forkChat', id: chat.id }); onClose?.(); });
        actions.appendChild(forkBtn);
        if (multiBranch) {
          const delBtn = document.createElement('button');
          delBtn.type = 'button';
          delBtn.className = 'gt-mini-btn is-danger';
          delBtn.textContent = 'Delete';
          delBtn.title = 'Delete only this branch';
          delBtn.addEventListener('click', () => {
            vscode.postMessage({ type: 'deleteChat', id: chat.id, scope: 'branch' });
            setTimeout(() => requestData({ limit: state.limit || 250 }), 80);
          });
          actions.appendChild(delBtn);
        }

        subLine.appendChild(actions);
        main.append(titleLine, subLine);

        const meta = document.createElement('div');
        meta.className = 'gt-meta';
        const agent = document.createElement('span');
        agent.className = 'gt-author';
        agent.textContent = chat.latestAgent || `${chat.messageCount} msgs`;
        const when = document.createElement('span');
        when.textContent = formatWhen(Date.parse(chat.updatedAt || ''));
        meta.append(agent, when);

        row.append(graphCell, main, meta);
        rowWrap.appendChild(row);
        listEl.appendChild(rowWrap);
      }
    }

    function render() {
      const data = state.data;
      const familyChats = getFamilyChats(data);
      const activeFamilyCount = Math.max(1, familyChats.filter((c) => !c.mergedInto).length);
      const mergedFamilyCount = familyChats.filter((c) => Boolean(c.mergedInto)).length;
      const showFamilyTab = familyChats.length > 1 || state.tab === 'family';
      const familyTabBtn = tabButtons.get('family');
      if (familyTabBtn) {
        familyTabBtn.hidden = !showFamilyTab;
        familyTabBtn.textContent = activeFamilyCount > 1 ? `This chat (${activeFamilyCount})` : 'This chat';
      }
      syncTabs();
      const isGit = data?.mode === 'git';
      commitToggleBtn.hidden = !isGit;
      branchToggleBtn.hidden = !isGit;
      const dirtyCount = data?.dirtyFiles?.length || 0;
      commitToggleBtn.querySelector('span').textContent = dirtyCount > 0 ? `Commit (${dirtyCount})` : 'Commit';
      commitToggleBtn.disabled = dirtyCount === 0;
      if (onSummary && data) {
        if (state.tab === 'family') {
          const base = `${activeFamilyCount} branch${activeFamilyCount === 1 ? '' : 'es'}`;
          onSummary(mergedFamilyCount > 0 ? `${base} · ${mergedFamilyCount} merged` : base);
        } else if (data.mode === 'git' && state.tab !== 'chats') {
          const localBranches = (data.branches || []).filter((b) => !b.isRemote).length;
          const secondaryWts = (data.worktrees || []).filter((w) => !w.isMain && !w.bare);
          const activeWtCount = secondaryWts.filter((w) => !isCleanMergedWorktree(w)).length;
          const mergedWtCount = secondaryWts.length - activeWtCount;
          const wtParts = [];
          if (activeWtCount) wtParts.push(`${activeWtCount} worktree${activeWtCount === 1 ? '' : 's'}`);
          if (mergedWtCount) wtParts.push(`${mergedWtCount} merged`);
          onSummary(`${localBranches} branch${localBranches === 1 ? '' : 'es'}${wtParts.length ? ` · ${wtParts.join(' · ')}` : ''}`);
        } else {
          const n = (data.chats || []).length;
          onSummary(`${n} chat${n === 1 ? '' : 's'}`);
        }
      }

      // Banner: error or non-Git init prompt
      bannerEl.className = 'gt-banner';
      bannerEl.replaceChildren();
      if (state.error) {
        bannerEl.hidden = false;
        bannerEl.classList.add('is-error');
        bannerEl.textContent = state.error;
      } else if (data && data.mode === 'chats-only' && state.tab !== 'family') {
        bannerEl.hidden = false;
        const msg = document.createElement('span');
        msg.textContent = 'This project is not a Git repository yet — showing conversation forks.';
        const initBtn = document.createElement('button');
        initBtn.type = 'button';
        initBtn.className = 'gt-btn is-primary';
        initBtn.textContent = 'Initialize Git repository';
        initBtn.addEventListener('click', () => vscode.postMessage({ type: 'gitTreeAction', action: 'initRepo' }));
        bannerEl.append(msg, initBtn);
      } else {
        bannerEl.hidden = true;
      }

      listEl.replaceChildren();
      if (state.loading && !data) {
        const empty = document.createElement('div');
        empty.className = 'gt-empty';
        empty.textContent = 'Loading versions and branches…';
        listEl.appendChild(empty);
        return;
      }
      if (!data) return;

      if (state.tab === 'family') {
        renderChatsMode(data, { familyOnly: true });
        return;
      }
      if (state.tab === 'chats' || data.mode === 'chats-only') {
        renderChatsMode(data);
        return;
      }

      const commits = data.commits || [];
      const laneRows = data.lanes?.rows || [];
      const maxLane = data.lanes?.maxLane || 0;
      const graphW = Math.max(54, LANE_OFFSET * 2 + maxLane * LANE_SPACING + 8);
      wrap.style.setProperty('--gt-graph-w', `${graphW}px`);

      // Map chats onto their commit SHA (or branch tip SHA) for inline pills
      const branchTipByName = new Map((data.branches || []).filter((b) => !b.isRemote).map((b) => [b.name, b.sha]));
      const chatsBySha = new Map();
      for (const chat of data.chats || []) {
        const anchor = (chat.worktreeBranch && branchTipByName.get(chat.worktreeBranch))
          || chat.gitCommit
          || chat.forkedAtCommit
          || (chat.gitBranch && branchTipByName.get(chat.gitBranch))
          || (chat.active ? data.headSha : null);
        if (!anchor) continue;
        if (!chatsBySha.has(anchor)) chatsBySha.set(anchor, []);
        chatsBySha.get(anchor).push(chat);
      }

      const q = state.query;

      // 0. Secondary worktrees strip: active worktrees stay visible; clean merged worktrees are labeled and collapsed by default.
      const secondaryWorktrees = (data.worktrees || []).filter((w) => !w.isMain && !w.bare);
      const visibleWorktrees = q
        ? secondaryWorktrees.filter((w) => `${w.branch || ''} ${w.path || ''} ${w.head || ''} worktree ${w.managed ? 'managed' : 'external'} ${w.merged ? 'merged' : ''}`.toLowerCase().includes(q))
        : secondaryWorktrees;
      const activeWorktrees = visibleWorktrees.filter((w) => !isCleanMergedWorktree(w));
      const mergedWorktrees = visibleWorktrees.filter((w) => isCleanMergedWorktree(w));

      const buildWorktreeRow = (wt) => {
        const cleanMerged = isCleanMergedWorktree(wt);
        const wtRow = document.createElement('div');
        wtRow.className = `gt-wt-row${wt.isCurrentCheckout ? ' is-current' : ''}${wt.missing ? ' is-missing' : ''}${cleanMerged ? ' is-merged' : ''}`;

        const wtLabel = wt.branch ? wt.branch.replace(/^clanker\//, '') : `detached@${String(wt.head || '').slice(0, 7)}`;
        const openTarget = document.createElement('button');
        openTarget.type = 'button';
        openTarget.className = 'gt-wt-main';
        const mergedHint = wt.merged ? `\nMerged into ${wt.mergedInto || 'main'}${wt.dirtyCount === 0 ? ' (clean)' : ''}` : '';
        openTarget.title = `${wt.branch || 'Detached HEAD'}\n${wt.path}${mergedHint}${wt.managed ? '' : '\nExternal worktree (Clanker will not delete it)'}`;
        openTarget.disabled = Boolean(wt.missing);
        openTarget.addEventListener('click', () => {
          vscode.postMessage({ type: 'gitTreeAction', action: 'openWorktreeChat', worktreePath: wt.path, branch: wt.branch || null });
          onClose?.();
        });

        const nameSpan = document.createElement('span');
        nameSpan.className = 'gt-wt-name';
        nameSpan.textContent = wtLabel;
        openTarget.appendChild(nameSpan);

        if (wt.isCurrentCheckout) {
          const cur = document.createElement('span');
          cur.className = 'gt-wt-tag is-current';
          cur.textContent = 'current';
          openTarget.appendChild(cur);
        }
        if (wt.merged) {
          const mrg = document.createElement('span');
          mrg.className = 'gt-wt-tag is-merged';
          mrg.textContent = 'merged';
          mrg.title = `Merged into ${wt.mergedInto || 'main'}`;
          openTarget.appendChild(mrg);
        }
        if (!wt.managed) {
          const ext = document.createElement('span');
          ext.className = 'gt-wt-tag is-external';
          ext.textContent = 'external';
          openTarget.appendChild(ext);
        }
        if (wt.detached) {
          const det = document.createElement('span');
          det.className = 'gt-wt-tag';
          det.textContent = 'detached';
          openTarget.appendChild(det);
        }
        if (wt.missing) {
          const mis = document.createElement('span');
          mis.className = 'gt-wt-tag is-danger';
          mis.textContent = 'missing';
          openTarget.appendChild(mis);
        } else if (wt.dirtyCount > 0) {
          const dirty = document.createElement('span');
          dirty.className = 'gt-wt-dirty';
          dirty.textContent = `${wt.dirtyCount} changed`;
          openTarget.appendChild(dirty);
        }

        const wtActions = document.createElement('div');
        wtActions.className = 'gt-wt-actions';
        if (!wt.isCurrentCheckout && !wt.missing) {
          const openBtn = document.createElement('button');
          openBtn.type = 'button';
          openBtn.className = cleanMerged ? 'gt-mini-btn' : 'gt-mini-btn is-accent';
          openBtn.textContent = (wt.linkedChatIds || []).length ? 'Open chat' : 'Adopt';
          openBtn.title = (wt.linkedChatIds || []).length ? `Switch to chat in ${wtLabel}` : `Open a new chat attached to ${wt.path}`;
          openBtn.addEventListener('click', () => {
            vscode.postMessage({ type: 'gitTreeAction', action: 'openWorktreeChat', worktreePath: wt.path, branch: wt.branch || null });
            onClose?.();
          });
          wtActions.appendChild(openBtn);
        }
        if (!wt.missing) {
          const diffBtn = document.createElement('button');
          diffBtn.type = 'button';
          diffBtn.className = 'gt-mini-btn';
          diffBtn.textContent = 'Diff';
          diffBtn.title = `Show changes in ${wtLabel}`;
          diffBtn.addEventListener('click', () => vscode.postMessage({ type: 'gitTreeAction', action: 'diffWorktree', worktreePath: wt.path }));
          wtActions.appendChild(diffBtn);

          const folderBtn = document.createElement('button');
          folderBtn.type = 'button';
          folderBtn.className = 'gt-mini-btn';
          folderBtn.textContent = 'Folder';
          folderBtn.title = `Open ${wt.path} in a new window`;
          folderBtn.addEventListener('click', () => vscode.postMessage({ type: 'gitTreeAction', action: 'openWorktreeFolder', worktreePath: wt.path }));
          wtActions.appendChild(folderBtn);
        }
        if (wt.managed) {
          const remBtn = document.createElement('button');
          remBtn.type = 'button';
          remBtn.className = 'gt-mini-btn is-danger';
          remBtn.textContent = 'Remove';
          remBtn.title = `Remove Clanker-managed worktree ${wtLabel}`;
          remBtn.addEventListener('click', () => vscode.postMessage({ type: 'gitTreeAction', action: 'removeWorktree', worktreePath: wt.path }));
          wtActions.appendChild(remBtn);
        }

        wtRow.append(openTarget, wtActions);
        return wtRow;
      };

      if (activeWorktrees.length > 0 || mergedWorktrees.length > 0) {
        const strip = document.createElement('div');
        strip.className = `gt-wt-strip${activeWorktrees.length === 0 ? ' is-merged-only' : ''}`;
        if (activeWorktrees.length > 0) {
          const stripHead = document.createElement('div');
          stripHead.className = 'gt-wt-strip-head';
          stripHead.append(worktreeIconSvg(), document.createTextNode(`Active worktrees (${activeWorktrees.length})`));
          strip.appendChild(stripHead);
          for (const wt of activeWorktrees) strip.appendChild(buildWorktreeRow(wt));
        }
        if (mergedWorktrees.length > 0) {
          const mergedExpanded = state.showMergedWorktrees || Boolean(q);
          const mergedToggle = document.createElement('button');
          mergedToggle.type = 'button';
          mergedToggle.className = `gt-wt-merged-toggle${activeWorktrees.length > 0 ? ' has-above' : ''}`;
          mergedToggle.setAttribute('aria-expanded', String(mergedExpanded));
          mergedToggle.append(
            worktreeIconSvg(),
            chevronSvg(),
            document.createTextNode(`Merged worktrees (${mergedWorktrees.length})`),
          );
          mergedToggle.addEventListener('click', () => {
            state.showMergedWorktrees = !state.showMergedWorktrees;
            render();
          });
          strip.appendChild(mergedToggle);
          if (mergedExpanded) {
            for (const wt of mergedWorktrees) strip.appendChild(buildWorktreeRow(wt));
          }
        }
        listEl.appendChild(strip);
      }

      // 1. Synthetic "Working copy" row at the top when dirty (Onshape live workspace model)
      if (dirtyCount > 0 && (!q || 'working copy uncommitted changes'.includes(q) || (data.headBranch || '').toLowerCase().includes(q))) {
        const rowWrap = document.createElement('div');
        rowWrap.className = 'gt-row-wrap is-active';
        const row = document.createElement('div');
        row.className = 'gt-row';

        const graphCell = document.createElement('div');
        graphCell.className = 'gt-graph-cell';
        graphCell.appendChild(drawRowSvg({
          lane: 0, colorIndex: 0,
          inEdges: [],
          outEdges: commits.length ? [{ fromLane: 0, toLane: 0, colorIndex: 0 }] : [],
          passingLanes: [],
          kind: 'wip',
          maxLane,
        }));

        const main = document.createElement('div');
        main.className = 'gt-main';
        const titleLine = document.createElement('div');
        titleLine.className = 'gt-title-line';
        const pill = document.createElement('span');
        pill.className = 'gt-pill is-current';
        pill.style.setProperty('--gt-lane-color', laneColor(0));
        pill.textContent = data.headBranch || 'HEAD';
        const subj = document.createElement('span');
        subj.className = 'gt-subject';
        subj.textContent = `Working copy · ${dirtyCount} uncommitted change${dirtyCount === 1 ? '' : 's'}`;
        titleLine.append(pill, subj);

        const subLine = document.createElement('div');
        subLine.className = 'gt-sub-line';
        const changesBtn = document.createElement('button');
        changesBtn.type = 'button';
        changesBtn.className = 'gt-changes-btn';
        const expanded = state.expandedChanges.has('wip');
        changesBtn.setAttribute('aria-expanded', String(expanded));
        changesBtn.append(chevronSvg(), document.createTextNode(`Show changes (${dirtyCount})…`));
        changesBtn.addEventListener('click', () => {
          if (state.expandedChanges.has('wip')) state.expandedChanges.delete('wip');
          else state.expandedChanges.set('wip', { loading: false, files: data.dirtyFiles });
          render();
        });

        const actions = document.createElement('div');
        actions.className = 'gt-row-actions';
        const commitNow = document.createElement('button');
        commitNow.type = 'button';
        commitNow.className = 'gt-mini-btn is-accent';
        commitNow.textContent = 'Create commit';
        commitNow.addEventListener('click', () => openComposer('commit'));
        actions.appendChild(commitNow);

        subLine.append(changesBtn, actions);
        main.append(titleLine, subLine);

        const meta = document.createElement('div');
        meta.className = 'gt-meta';
        meta.innerHTML = `<span class="gt-author">Working tree</span><span>Unsaved</span>`;

        row.append(graphCell, main, meta);
        rowWrap.appendChild(row);
        if (expanded) rowWrap.appendChild(renderChangesList('wip', data.dirtyFiles, null, commits.length ? [{ lane: 0, colorIndex: 0 }] : [], maxLane));
        listEl.appendChild(rowWrap);
      }

      // 2. Commit rows
      let shownCount = 0;
      for (let i = 0; i < commits.length; i++) {
        const commit = commits[i];
        const laneInfo = laneRows[i] || { lane: 0, colorIndex: 0, inEdges: [], outEdges: [], passingLanes: [] };
        const attachedChats = chatsBySha.get(commit.sha) || [];
        if (q) {
          const hay = `${commit.subject} ${commit.shortSha} ${commit.author} ${commit.refs.map((r) => r.name).join(' ')} ${attachedChats.map((c) => c.title).join(' ')}`.toLowerCase();
          if (!hay.includes(q)) continue;
        }
        shownCount++;

        const localRefs = commit.refs.filter((r) => !r.isRemote);
        const isTip = commit.isHead || localRefs.length > 0;
        const rowWrap = document.createElement('div');
        rowWrap.className = `gt-row-wrap${commit.isHead && dirtyCount === 0 ? ' is-active' : ''}`;

        const row = document.createElement('div');
        row.className = 'gt-row';

        const graphCell = document.createElement('div');
        graphCell.className = 'gt-graph-cell';
        const topInEdges = (i === 0 && dirtyCount > 0 && commit.isHead)
          ? [{ fromLane: 0, toLane: laneInfo.lane, colorIndex: 0 }, ...laneInfo.inEdges]
          : laneInfo.inEdges;
        graphCell.appendChild(drawRowSvg({
          lane: laneInfo.lane,
          colorIndex: laneInfo.colorIndex,
          inEdges: topInEdges,
          outEdges: laneInfo.outEdges,
          passingLanes: laneInfo.passingLanes,
          kind: isTip ? 'tip' : 'commit',
          maxLane,
        }));

        const main = document.createElement('div');
        main.className = 'gt-main';
        const titleLine = document.createElement('div');
        titleLine.className = 'gt-title-line';

        for (const ref of commit.refs) {
          const isWorktreePill = Boolean(!ref.isRemote && ref.worktreePath && !ref.worktreeIsMain);
          const pill = document.createElement(isWorktreePill ? 'button' : 'span');
          if (isWorktreePill) (pill as HTMLButtonElement).type = 'button';
          pill.className = `gt-pill${ref.isRemote ? ' is-remote' : ''}${ref.isCurrent ? ' is-current' : ''}${isWorktreePill ? ' is-worktree' : ''}${isWorktreePill && ref.worktreeManaged === false ? ' is-external-wt' : ''}`;
          pill.style.setProperty('--gt-lane-color', laneColor(laneInfo.colorIndex));
          if (isWorktreePill) {
            pill.appendChild(worktreeIconSvg());
            const label = document.createElement('span');
            label.textContent = ref.name;
            pill.appendChild(label);
            if (ref.worktreeDirty > 0) {
              const badge = document.createElement('span');
              badge.className = 'gt-pill-dirty';
              badge.textContent = `· ${ref.worktreeDirty}`;
              pill.appendChild(badge);
            }
            pill.title = `Worktree: ${ref.worktreePath}${ref.worktreeManaged === false ? ' (external)' : ''} · Click to open chat`;
            pill.addEventListener('click', () => {
              vscode.postMessage({ type: 'gitTreeAction', action: 'openWorktreeChat', worktreePath: ref.worktreePath, branch: ref.name });
              onClose?.();
            });
          } else {
            pill.textContent = ref.name;
            if (ref.worktreePath) pill.title = `Worktree: ${ref.worktreePath}`;
          }
          titleLine.appendChild(pill);
        }

        const subj = document.createElement('span');
        subj.className = 'gt-subject';
        subj.textContent = commit.subject;
        subj.title = `${commit.subject} (${commit.shortSha})`;
        titleLine.appendChild(subj);

        const sha = document.createElement('span');
        sha.className = 'gt-sha';
        sha.textContent = commit.shortSha;
        titleLine.appendChild(sha);

        for (const chat of attachedChats.slice(0, 2)) {
          const chatPill = document.createElement('button');
          chatPill.type = 'button';
          chatPill.className = `gt-pill is-chat${chat.active ? ' is-active-chat' : ''}`;
          chatPill.textContent = chat.title;
          chatPill.title = `Open chat: ${chat.title}`;
          chatPill.addEventListener('click', () => { vscode.postMessage({ type: 'restoreChat', id: chat.id }); onClose?.(); });
          titleLine.appendChild(chatPill);
        }

        const subLine = document.createElement('div');
        subLine.className = 'gt-sub-line';

        const changesBtn = document.createElement('button');
        changesBtn.type = 'button';
        changesBtn.className = 'gt-changes-btn';
        const expanded = state.expandedChanges.has(commit.sha);
        changesBtn.setAttribute('aria-expanded', String(expanded));
        changesBtn.append(chevronSvg(), document.createTextNode('Show changes…'));
        changesBtn.addEventListener('click', () => {
          if (state.expandedChanges.has(commit.sha)) {
            state.expandedChanges.delete(commit.sha);
            render();
          } else {
            state.expandedChanges.set(commit.sha, { loading: true, files: [] });
            render();
            vscode.postMessage({ type: 'requestCommitChanges', sha: commit.sha });
          }
        });

        const actions = document.createElement('div');
        actions.className = 'gt-row-actions';

        // Switch / Open worktree / Merge for non-current local branch tips
        const switchableBranch = localRefs.find((r) => !r.isCurrent);
        if (switchableBranch) {
          if (switchableBranch.worktreePath) {
            const openWtBtn = document.createElement('button');
            openWtBtn.type = 'button';
            openWtBtn.className = 'gt-mini-btn is-accent';
            openWtBtn.textContent = 'Open worktree';
            openWtBtn.title = `Open chat in worktree ${switchableBranch.worktreePath}`;
            openWtBtn.addEventListener('click', () => {
              vscode.postMessage({ type: 'gitTreeAction', action: 'openWorktreeChat', worktreePath: switchableBranch.worktreePath, branch: switchableBranch.name });
              onClose?.();
            });
            actions.appendChild(openWtBtn);

            const diffWtBtn = document.createElement('button');
            diffWtBtn.type = 'button';
            diffWtBtn.className = 'gt-mini-btn';
            diffWtBtn.textContent = 'Diff';
            diffWtBtn.title = `Show changes in ${switchableBranch.name}`;
            diffWtBtn.addEventListener('click', () => vscode.postMessage({ type: 'gitTreeAction', action: 'diffWorktree', worktreePath: switchableBranch.worktreePath }));
            actions.appendChild(diffWtBtn);
          } else {
            const switchBtn = document.createElement('button');
            switchBtn.type = 'button';
            switchBtn.className = 'gt-mini-btn is-accent';
            switchBtn.textContent = 'Switch';
            switchBtn.title = `Switch to ${switchableBranch.name}`;
            switchBtn.addEventListener('click', () => vscode.postMessage({ type: 'gitTreeAction', action: 'checkout', branch: switchableBranch.name }));
            actions.appendChild(switchBtn);
          }

          const mergeBtn = document.createElement('button');
          mergeBtn.type = 'button';
          mergeBtn.className = 'gt-mini-btn';
          mergeBtn.textContent = 'Merge';
          mergeBtn.title = `Merge ${switchableBranch.name} into ${data.headBranch || 'HEAD'}`;
          mergeBtn.addEventListener('click', () => vscode.postMessage({ type: 'gitTreeAction', action: 'merge', branch: switchableBranch.name }));
          actions.appendChild(mergeBtn);

          if (switchableBranch.worktreePath) {
            const folderBtn = document.createElement('button');
            folderBtn.type = 'button';
            folderBtn.className = 'gt-mini-btn';
            folderBtn.textContent = 'Folder';
            folderBtn.title = `Open ${switchableBranch.worktreePath} in a new window`;
            folderBtn.addEventListener('click', () => vscode.postMessage({ type: 'gitTreeAction', action: 'openWorktreeFolder', worktreePath: switchableBranch.worktreePath }));
            actions.appendChild(folderBtn);

            if (switchableBranch.worktreeManaged) {
              const removeBtn = document.createElement('button');
              removeBtn.type = 'button';
              removeBtn.className = 'gt-mini-btn is-danger';
              removeBtn.textContent = 'Remove';
              removeBtn.title = `Remove Clanker-managed worktree ${switchableBranch.name}`;
              removeBtn.addEventListener('click', () => vscode.postMessage({ type: 'gitTreeAction', action: 'removeWorktree', worktreePath: switchableBranch.worktreePath }));
              actions.appendChild(removeBtn);
            }
          }
        }

        const branchBtn = document.createElement('button');
        branchBtn.type = 'button';
        branchBtn.className = 'gt-mini-btn';
        branchBtn.textContent = 'Branch here';
        branchBtn.addEventListener('click', () => openComposer('branch', commit.sha));
        actions.appendChild(branchBtn);

        const forkBtn = document.createElement('button');
        forkBtn.type = 'button';
        forkBtn.className = 'gt-mini-btn';
        forkBtn.textContent = 'Fork chat';
        forkBtn.title = `Start a forked chat anchored at ${commit.shortSha}`;
        forkBtn.addEventListener('click', () => {
          vscode.postMessage({ type: 'gitTreeAction', action: 'forkChatAtCommit', sha: commit.sha, branch: localRefs[0]?.name || data.headBranch || null });
          onClose?.();
        });
        actions.appendChild(forkBtn);

        subLine.append(changesBtn, actions);
        main.append(titleLine, subLine);

        const meta = document.createElement('div');
        meta.className = 'gt-meta';
        const author = document.createElement('span');
        author.className = 'gt-author';
        author.textContent = commit.author;
        const when = document.createElement('span');
        when.textContent = formatWhen(commit.at);
        meta.append(author, when);

        row.append(graphCell, main, meta);
        rowWrap.appendChild(row);
        if (expanded) {
          const contRails = [
            ...laneInfo.passingLanes,
            ...laneInfo.outEdges.map((e) => ({ lane: e.toLane, colorIndex: e.colorIndex })),
          ];
          rowWrap.appendChild(renderChangesList(commit.sha, state.expandedChanges.get(commit.sha)?.files || [], commit.sha, contRails, maxLane));
        }
        listEl.appendChild(rowWrap);
      }

      if (shownCount === 0 && dirtyCount === 0) {
        const empty = document.createElement('div');
        empty.className = 'gt-empty';
        empty.textContent = q ? 'No matching commits or branches.' : 'No commits in this repository yet. Make changes and create your first commit.';
        listEl.appendChild(empty);
      }

      if (data.hasMore && !q) {
        const footer = document.createElement('div');
        footer.className = 'gt-footer';
        const moreBtn = document.createElement('button');
        moreBtn.type = 'button';
        moreBtn.className = 'gt-btn';
        moreBtn.textContent = 'Load more commits';
        moreBtn.addEventListener('click', () => requestData({ limit: commits.length + 250 }));
        footer.appendChild(moreBtn);
        listEl.appendChild(footer);
      }
    }

    return {
      show(opts: GitTreeShowOptions = {}) {
        state.tab = opts?.tab || 'all';
        state.focusChatId = opts?.focusChatId || null;
        state.query = '';
        searchInput.value = '';
        syncTabs();
        requestData({ skip: 0 });
      },
      refresh() {
        requestData({ skip: 0 });
      },
      onMessage(message) {
        if (message.type === 'gitTreeData') {
          state.loading = false;
          state.error = message.error || '';
          state.data = message.tree || null;
          render();
          return true;
        }
        if (message.type === 'gitCommitChanges') {
          state.expandedChanges.set(message.sha, { loading: false, files: message.files || [] });
          render();
          return true;
        }
        if (message.type === 'gitTreeError') {
          state.error = message.error || 'Git action failed.';
          render();
          return true;
        }
        return false;
      },
    };
  };
})();
