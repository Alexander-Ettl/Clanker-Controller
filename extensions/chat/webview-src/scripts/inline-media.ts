(() => {
  'use strict';

  const AUDIO_EXTS = new Set(['mp3', 'wav', 'ogg', 'oga', 'opus', 'm4a', 'm4b', 'm4r', 'aac', 'flac', 'aiff', 'aif', 'wma', 'weba', 'mka', 'amr', 'caf', 'alac', 'mp2', 'ac3']);
  const VIDEO_EXTS = new Set(['mp4', 'm4v', 'webm', 'mov', 'ogv', 'mkv', 'avi', 'm2ts']);
  const OTIO_EXTS = new Set(['otio']);
  const PDF_EXTS = new Set(['pdf']);
  const TABLE_EXTS = new Set(['csv', 'tsv']);
  const CAD_EXTS = new Set([
    'stl', 'obj', 'step', 'stp', 'igs', 'iges', '3mf', 'gcode', 'gco', 'nc', 'ngc', 'cnc', 'tap', 'ply', 'splat', 'spz', 'glb', 'gltf', 'fbx', 'usd', 'usda', 'usdc', 'usdz', 'vrm', 'tscn', 'escn', 'unity', 'prefab', 'off', 'amf', 'blend', 'dxf', 'dwg',
    'gtl', 'gbl', 'gts', 'gbs', 'gto', 'gbo', 'gko', 'gtp', 'gbp', 'gm1', 'gm2', 'g1', 'g2', 'g3', 'g4', 'gbr',
    'drl', 'xln', 'pos',
  ]);

  const AUDIO_SPEEDS = [1, 1.25, 1.5, 2, 0.75];
  const VIDEO_SPEEDS = [1, 1.5, 2, 0.5];
  const WAVE_BARS = 72;

  const svg = (body) => `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  const ICONS = {
    play: '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M5.15 3.35c0-.66.72-1.05 1.28-.7l6.25 4.0a.84.84 0 0 1 0 1.4l-6.25 4.0a.84.84 0 0 1-1.28-.7V3.35Z"/></svg>',
    pause: '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><rect x="4" y="3.25" width="3" height="9.5" rx="1"/><rect x="9" y="3.25" width="3" height="9.5" rx="1"/></svg>',
    stepBack: svg('<path d="M9.75 4.25 6 8l3.75 3.75"/>'),
    stepFwd: svg('<path d="M6.25 4.25 10 8l-3.75 3.75"/>'),
    volume: svg('<path d="M2.75 6.25h2.4L8.5 3.5v9l-3.35-2.75h-2.4z"/><path d="M10.7 5.9a2.8 2.8 0 0 1 0 4.2"/><path d="M12.5 4.2a5.2 5.2 0 0 1 0 7.6"/>'),
    volumeLow: svg('<path d="M2.75 6.25h2.4L8.5 3.5v9l-3.35-2.75h-2.4z"/><path d="M11 5.6a3.4 3.4 0 0 1 0 4.8"/>'),
    muted: svg('<path d="M2.75 6.25h2.4L8.5 3.5v9l-3.35-2.75h-2.4z"/><path d="m11 6 3 4m0-4-3 4"/>'),
    loop: svg('<path d="M11.5 3.5H5.25A2.75 2.75 0 0 0 2.5 6.25v.5"/><path d="m10 2 1.75 1.5L10 5"/><path d="M4.5 12.5h6.25a2.75 2.75 0 0 0 2.75-2.75v-.5"/><path d="m6 14-1.75-1.5L6 11"/>'),
    expand: svg('<path d="M9.75 2.75h3.5v3.5M6.25 13.25h-3.5v-3.5M13.25 2.75 9 7M2.75 13.25 7 9"/>'),
    fullscreen: svg('<path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10"/>'),
    download: svg('<path d="M8 2.5v7.25M5.25 7.25 8 10l2.75-2.75M3.25 12.75h9.5"/>'),
    popout: svg('<path d="M6.5 3.5H3.75a1 1 0 0 0-1 1v7.75a1 1 0 0 0 1 1h7.75a1 1 0 0 0 1-1V9.5"/><path d="M9 2.75h4.25V7M7 9l6.25-6.25"/>'),
    pip: svg('<rect x="2" y="3" width="12" height="10" rx="1.6"/><rect x="7.5" y="7.5" width="4.75" height="3.75" rx="0.8" fill="currentColor" stroke="none"/>'),
    markup: svg('<path d="M10.5 3.5l2 2M3 13l.7-2.8 7-7 2.1 2.1-7 7L3 13z"/>'),
    camera: svg('<path d="M2.2 5.4A1.5 1.5 0 0 1 3.7 3.9h1.4l.9-1.4h4l.9 1.4h1.4a1.5 1.5 0 0 1 1.5 1.5v6.4a1.5 1.5 0 0 1-1.5 1.5H3.7a1.5 1.5 0 0 1-1.5-1.5z"/><circle cx="8" cy="8.6" r="2.4"/>'),
    reply: svg('<path d="M6.5 4.25 2.75 8l3.75 3.75"/><path d="M3 8h6.25a4 4 0 0 1 4 4v.75"/>'),
    close: svg('<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>'),
    music: svg('<circle cx="4.5" cy="11.5" r="2"/><circle cx="11.5" cy="11.5" r="2"/><path d="M6.5 11.5V3.2h7v8.3M6.5 6.2h7"/>'),
    table: svg('<rect x="2.2" y="2.2" width="11.6" height="11.6" rx="1.6"/><path d="M2.2 6.8h11.6M6.8 2.2v11.6"/>'),
  };

  function kindForExt(ext) {
    const clean = String(ext || '').replace(/^\./, '').toLowerCase();
    if (AUDIO_EXTS.has(clean)) return 'audio';
    if (VIDEO_EXTS.has(clean)) return 'video';
    if (OTIO_EXTS.has(clean)) return 'otio';
    if (PDF_EXTS.has(clean)) return 'pdf';
    if (/^(?:docx?|xlsx?|pptx|pages|numbers|key)$/.test(clean)) return 'office';
    if (TABLE_EXTS.has(clean)) return 'table';
    if (CAD_EXTS.has(clean)) return 'cad';
    return null;
  }

  function formatTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
    const whole = Math.floor(seconds);
    const h = Math.floor(whole / 3600);
    const m = Math.floor((whole % 3600) / 60);
    const s = String(whole % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
  }

  function formatTimePrecise(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return '0:00.0';
    const tenths = Math.round(seconds * 10);
    const whole = Math.floor(tenths / 10);
    const frac = tenths % 10;
    return `${formatTime(whole)}.${frac}`;
  }

  function formatBytes(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return '';
    if (n < 1024) return `${n} B`;
    if (n < 1048576) return `${Math.round(n / 1024)} KB`;
    return `${(n / 1048576).toFixed(1)} MB`;
  }

  function computePeaks(samples, barCount = WAVE_BARS) {
    const count = Math.max(8, Math.min(256, Math.round(Number(barCount) || WAVE_BARS)));
    const out = new Array(count).fill(0.18);
    if (!samples || !samples.length) return out;
    const len = samples.length;
    const blockSize = Math.max(1, Math.floor(len / count));
    const stride = Math.max(1, Math.floor(blockSize / 64));
    let maxPeak = 0;
    for (let i = 0; i < count; i++) {
      const start = Math.floor((i * len) / count);
      const end = Math.min(len, Math.max(start + 1, Math.floor(((i + 1) * len) / count)));
      let peak = 0;
      for (let j = start; j < end; j += stride) {
        const amp = Math.abs(samples[j]);
        if (amp > peak) peak = amp;
      }
      out[i] = peak;
      if (peak > maxPeak) maxPeak = peak;
    }
    const norm = maxPeak > 1e-4 ? maxPeak : 1;
    for (let i = 0; i < count; i++) {
      out[i] = Number(Math.max(0.12, Math.min(1, out[i] / norm)).toFixed(3));
    }
    return out;
  }

  function fallbackPeaks(seedText = '', barCount = WAVE_BARS) {
    let h = 2166136261;
    for (let i = 0; i < seedText.length; i++) h = Math.imul(h ^ seedText.charCodeAt(i), 16777619);
    const out = new Array(barCount);
    for (let i = 0; i < barCount; i++) {
      h = Math.imul(h ^ (i + 17), 16777619);
      const env = 0.45 + 0.55 * Math.sin(((i + 1) / (barCount + 1)) * Math.PI);
      const jitter = ((h >>> 0) % 1000) / 1000;
      out[i] = Number(Math.max(0.16, Math.min(0.95, env * (0.35 + jitter * 0.65))).toFixed(3));
    }
    return out;
  }

  const peakCache = new Map();
  function decodeWaveform(uri, barCount = WAVE_BARS) {
    if (!uri || typeof fetch !== 'function') return Promise.resolve(null);
    // Prefer OfflineAudioContext so decoding peaks never opens a live OS playback stream (taskbar speaker badge).
    const OfflineCtx = typeof window !== 'undefined' && (window.OfflineAudioContext || window.webkitOfflineAudioContext);
    const AudioCtx = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
    if (!OfflineCtx && !AudioCtx) return Promise.resolve(null);
    const key = `${barCount}:${uri}`;
    if (!peakCache.has(key)) {
      const job = (async () => {
        let ctx = null;
        try {
          const res = await fetch(uri);
          const buf = await res.arrayBuffer();
          ctx = OfflineCtx ? new OfflineCtx(1, 1, 44100) : new AudioCtx();
          const audioBuf = await ctx.decodeAudioData(buf.slice(0));
          const ch0 = audioBuf.getChannelData(0);
          return computePeaks(ch0, barCount);
        } catch {
          return null;
        } finally {
          if (ctx?.close) void Promise.resolve(ctx.close()).catch(() => {});
        }
      })();
      peakCache.set(key, job);
      if (peakCache.size > 32) peakCache.delete(peakCache.keys().next().value);
    }
    return peakCache.get(key);
  }

  function parseTableSnippet(text, name = '', { maxRows = 4, maxCols = 6 } = {}) {
    const raw = String(text || '').replace(/^\uFEFF/, '');
    if (!raw.trim()) return null;
    const firstLine = raw.slice(0, raw.search(/\r|\n|$/));
    const count = (ch) => firstLine.split(ch).length - 1;
    const delimiter = /\.tsv$/i.test(name) ? '\t' : count(';') > count(',') && count(';') >= count('\t') ? ';' : count('\t') > count(',') ? '\t' : ',';
    const rows = [];
    let row = [], field = '', quoted = false, totalRows = 0;
    const pushField = () => { row.push(field); field = ''; };
    const pushRow = () => {
      pushField();
      if (row.some((cell) => cell !== '')) {
        totalRows += 1;
        if (rows.length < maxRows) rows.push(row);
      }
      row = [];
    };
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (quoted) {
        if (ch === '"') { if (raw[i + 1] === '"') { field += '"'; i += 1; } else quoted = false; }
        else field += ch;
      } else if (ch === '"' && field === '') quoted = true;
      else if (ch === delimiter) pushField();
      else if (ch === '\n') pushRow();
      else if (ch === '\r') { if (raw[i + 1] === '\n') i += 1; pushRow(); }
      else field += ch;
    }
    if (field !== '' || row.length) pushRow();
    if (!rows.length) return null;
    const totalCols = Math.max(...rows.map((r) => r.length));
    const header = rows[0].slice(0, maxCols);
    const body = rows.slice(1).map((r) => header.map((_, idx) => r[idx] ?? ''));
    return {
      header,
      body,
      totalRows: Math.max(0, totalRows - 1),
      totalCols,
      clippedCols: totalCols > maxCols,
      clippedRows: totalRows - 1 > body.length,
    };
  }

  interface InlineMediaHooks {
    openFile?: (path: string, line?: number) => void;
    onDownload?: (reply: any) => void;
    onExpand?: (reply?: any, extra?: any) => void;
    onFullscreen?: (payload: any) => void;
    onAnswerRange?: (payload: any) => void;
    onTranscode?: (filePath: string) => Promise<any> | any;
    onLoadVideo?: (filePath: string) => Promise<any> | any;
    onLoadCad?: (filePath: string) => Promise<any> | any;
    onMarkupVideo?: (payload: any) => void;
    onImportOtio?: (reply: any) => void;
    onMarkupPdf?: (payload: any) => void;
    onMarkupCad?: (payload: any) => void;
    onAttachCad?: (payload: any) => void;
    onAnswerCad?: (payload: any) => void;
    onBlenderRender?: (payload: any) => void;
    onOpenSlicer?: (payload: any) => Promise<any>;
  }

  const activePlayers = new Set<HTMLMediaElement>();
  const activeVideoCards = new Set<any>();
  const activeCadCards = new Set<any>();
  const MAX_LIVE_INLINE_CAD = 2;

  function pauseOthers(activeEl: HTMLMediaElement | null) {
    for (const media of activePlayers) {
      if (!media.isConnected) { activePlayers.delete(media); continue; }
      if (media !== activeEl && !media.paused) media.pause();
    }
  }

  function unloadOtherVideos(keepCard: any) {
    for (const other of [...activeVideoCards]) {
      if (other === keepCard) continue;
      activeVideoCards.delete(other);
      if (!other.isConnected) {
        cleanupCardMedia(other);
        continue;
      }
      if (typeof other._unloadVideoToPoster === 'function') other._unloadVideoToPoster();
      else cleanupCardMedia(other);
    }
  }

  const offscreenVideoObserver = typeof IntersectionObserver === 'function'
    ? new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        if (isIntersecting) continue;
        const card = target as any;
        const v = card._videoEl;
        if (v && v.paused && typeof card._unloadVideoToPoster === 'function') {
          offscreenVideoObserver.unobserve(card);
          activeVideoCards.delete(card);
          card._unloadVideoToPoster();
        }
      }
    }, { rootMargin: '1400px 0px' })
    : null;

  function enforceCadCap(keepCard: any) {
    for (const c of [...activeCadCards]) {
      if (!c.isConnected) activeCadCards.delete(c);
    }
    while (activeCadCards.size >= MAX_LIVE_INLINE_CAD) {
      const oldest = activeCadCards.values().next().value;
      if (!oldest || oldest === keepCard) break;
      activeCadCards.delete(oldest);
      if (typeof oldest._unloadCadToDeferred === 'function') oldest._unloadCadToDeferred();
      else oldest._cadDispose?.();
    }
  }

  function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string | null): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function iconBtn(cls: string, label: string, iconHtml: string, onClick?: (btn: HTMLButtonElement, event: MouseEvent) => void): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = cls;
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.innerHTML = iconHtml;
    if (onClick) btn.addEventListener('click', (event) => { event.stopPropagation(); onClick(btn, event); });
    return btn;
  }

  const SKEL_ICONS = {
    cad: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2.8 20 7.4v9.2l-8 4.6-8-4.6V7.4z"/><path d="M12 12 20 7.4M12 12 4 7.4M12 12v9.2"/></svg>',
    video: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8.5 6.4c0-.9.98-1.45 1.76-.98l8.8 5.6c.72.46.72 1.5 0 1.96l-8.8 5.6c-.78.47-1.76-.08-1.76-.98V6.4z"/></svg>',
  };
  const AUDIO_SKEL_BARS = [34, 62, 48, 86, 54, 96, 42, 74, 90, 58, 44, 78, 66, 92, 50, 70, 84, 40, 60, 76, 46, 56, 36, 48];

  function skelActions(count) {
    const actions = el('div', 'media-actions media-skel-actions');
    actions.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < count; i++) actions.append(el('span', 'media-skel-dot'));
    return actions;
  }

  function skelHead(shown, { badgeText = '', actionCount = 2 } = {}) {
    const head = el('div', 'chat-media-head');
    if (badgeText) head.append(el('span', 'cad-format-badge', badgeText));
    const title = el('span', 'chat-media-name', shown);
    title.title = shown;
    const meta = el('span', 'media-skel-bar media-skel-meta');
    meta.setAttribute('aria-hidden', 'true');
    head.append(title, meta, skelActions(actionCount));
    return head;
  }

  function buildSkeletonChildren({ shown, ext, kind }) {
    if (kind === 'cad') {
      const format = (typeof window !== 'undefined' && window.cadParsers?.formatLabel)
        ? window.cadParsers.formatLabel(ext)
        : String(ext || 'CAD').toUpperCase();
      const head = skelHead(shown, { badgeText: format, actionCount: 3 });
      const stage = el('div', 'media-skel-stage is-cad');
      stage.setAttribute('aria-hidden', 'true');
      const hud = el('div', 'media-skel-hud');
      const hudLeft = el('span', 'media-skel-pill is-wide');
      const hudRight = el('span', 'media-skel-pill');
      hud.append(hudLeft, hudRight);
      const glyph = el('span', 'media-skel-glyph');
      glyph.innerHTML = SKEL_ICONS.cad;
      stage.append(hud, glyph);
      return [head, stage];
    }
    if (kind === 'video') {
      const stage = el('div', 'media-skel-stage is-video');
      stage.setAttribute('aria-hidden', 'true');
      const playBadge = el('span', 'media-skel-play-badge');
      playBadge.innerHTML = SKEL_ICONS.video;
      stage.append(playBadge);
      return [stage];
    }
    if (kind === 'audio') {
      const play = el('span', 'media-skel-play');
      play.setAttribute('aria-hidden', 'true');
      const main = el('div', 'media-audio-main');
      const top = el('div', 'media-audio-top');
      const title = el('span', 'chat-media-name', shown);
      title.title = shown;
      top.append(title, el('span', 'media-skel-bar media-skel-meta'), skelActions(2));
      const row = el('div', 'media-scrub-row is-waveform');
      row.setAttribute('aria-hidden', 'true');
      const wave = el('div', 'media-skel-wave');
      for (const h of AUDIO_SKEL_BARS) {
        const bar = el('span', 'media-skel-wave-bar');
        bar.style.setProperty('--h', `${h}%`);
        wave.append(bar);
      }
      row.append(wave, el('span', 'media-skel-bar is-time'));
      main.append(top, row);
      return [play, main];
    }
    if (kind === 'pdf') {
      const sheet = el('div', 'chat-pdf-sheet is-skel');
      sheet.setAttribute('aria-hidden', 'true');
      sheet.append(el('span', 'chat-pdf-badge', 'PDF'));
      return [sheet];
    }
    if (kind === 'office') {
      const format = String(ext || 'DOC').toUpperCase();
      const thumb = el('span', 'chat-pdf-thumb is-skel');
      thumb.setAttribute('aria-hidden', 'true');
      thumb.append(el('span', 'chat-pdf-badge', format));
      const info = el('div', 'chat-pdf-info is-skel');
      const title = el('span', 'chat-media-name', shown);
      title.title = shown;
      const meta = el('span', 'media-skel-bar is-doc-meta');
      meta.setAttribute('aria-hidden', 'true');
      info.append(title, meta);
      return [thumb, info, skelActions(1)];
    }
    if (kind === 'table') {
      const head = skelHead(shown, { actionCount: 2 });
      const body = el('div', 'media-skel-table');
      body.setAttribute('aria-hidden', 'true');
      const widths = [
        [24, 22, 16, 18],
        [28, 18, 14, 16],
        [20, 24, 15, 14],
        [26, 20, 13, 18],
      ];
      widths.forEach((cols, rIdx) => {
        const row = el('div', `media-skel-trow${rIdx === 0 ? ' is-head' : ''}`);
        for (const w of cols) {
          const cell = el('span', 'media-skel-bar');
          cell.style.setProperty('--w', `${w}%`);
          row.append(cell);
        }
        body.append(row);
      });
      return [head, body];
    }
    return [skelHead(shown, { actionCount: 2 })];
  }

  function buildCard({ file, ext, label, kind }) {
    const shown = label || String(file || '').split(/[\\/]/).pop() || file;
    const card = el('div', `chat-media-card is-${kind} is-loading`);
    card.dataset.path = file;
    card.dataset.label = shown;
    card.dataset.ext = ext;
    card.dataset.mediaKind = kind;
    card.setAttribute('aria-busy', 'true');
    card.append(...buildSkeletonChildren({ shown, ext, kind }));
    return card;
  }

  const volumeListeners = new Set<{ isConnected: () => boolean; sync: (vol: number) => void }>();
  const clampVol = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(100, Math.max(0, Math.round(n))) : 100;
  };
  let lastNonZeroVolume = clampVol(typeof window !== 'undefined' ? window.CLANKER_VOLUME : 100) || 70;
  const getGlobalVolume = () => clampVol(typeof window !== 'undefined' ? window.CLANKER_VOLUME : 100);
  const setGlobalVolume = (pct, { persist = true } = {}) => {
    const next = clampVol(pct);
    if (next > 0) lastNonZeroVolume = next;
    if (typeof window !== 'undefined' && typeof window.setClankerVolume === 'function') {
      window.setClankerVolume(next, { persist });
    } else if (typeof window !== 'undefined') {
      window.CLANKER_VOLUME = next;
      window.dispatchEvent(new CustomEvent('clanker-volume-changed', { detail: { volume: next } }));
    }
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('clanker-volume-changed', (ev) => {
      const next = clampVol(ev?.detail?.volume ?? window.CLANKER_VOLUME);
      if (next > 0) lastNonZeroVolume = next;
      for (const listener of [...volumeListeners]) {
        if (!listener.isConnected()) { volumeListeners.delete(listener); continue; }
        listener.sync(next);
      }
    });
  }

  function buildVolumeControl(media, muteBtn) {
    const wrap = el('div', 'media-vol-wrap');
    const pop = el('div', 'media-vol-pop');
    const slider = el('div', 'media-vol-slider');
    slider.tabIndex = 0;
    slider.setAttribute('role', 'slider');
    slider.setAttribute('aria-label', 'Clanker Controller volume');
    slider.setAttribute('aria-orientation', 'horizontal');
    slider.setAttribute('aria-valuemin', '0');
    slider.setAttribute('aria-valuemax', '100');
    const track = el('div', 'media-vol-track');
    const fill = el('div', 'media-vol-fill');
    const thumb = el('div', 'media-vol-thumb');
    thumb.setAttribute('aria-hidden', 'true');
    track.append(fill, thumb);
    slider.append(track);
    pop.append(slider);
    wrap.append(muteBtn, pop);

    let localMuted = false;
    const sync = (globalVol = getGlobalVolume()) => {
      const v = clampVol(globalVol);
      const effective = localMuted ? 0 : v;
      media.volume = v / 100;
      media.muted = effective === 0;
      const isMuted = media.muted;
      muteBtn.innerHTML = isMuted ? ICONS.muted : (effective < 50 ? ICONS.volumeLow : ICONS.volume);
      muteBtn.setAttribute('aria-pressed', String(isMuted));
      muteBtn.title = isMuted ? 'Unmute' : `Mute (${effective}%)`;
      muteBtn.classList.toggle('is-active', isMuted);
      slider.style.setProperty('--vol-pct', `${effective}%`);
      slider.setAttribute('aria-valuenow', String(effective));
      slider.setAttribute('aria-valuetext', `${effective}%`);
    };

    const volFromPointer = (clientX) => {
      const rect = track.getBoundingClientRect();
      if (!rect.width) return getGlobalVolume();
      const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
      return clampVol(ratio * 100);
    };

    let dragging = false;
    let liveVol = getGlobalVolume();
    slider.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      dragging = true;
      wrap.classList.add('is-dragging');
      slider.setPointerCapture?.(event.pointerId);
      localMuted = false;
      liveVol = volFromPointer(event.clientX);
      setGlobalVolume(liveVol, { persist: false });
      sync(liveVol);
    });
    slider.addEventListener('pointermove', (event) => {
      if (!dragging) return;
      const next = volFromPointer(event.clientX);
      if (next !== liveVol) {
        liveVol = next;
        localMuted = false;
        setGlobalVolume(liveVol, { persist: false });
        sync(liveVol);
      }
    });
    const finishDrag = () => {
      if (!dragging) return;
      dragging = false;
      wrap.classList.remove('is-dragging');
      setGlobalVolume(liveVol, { persist: true });
      sync(liveVol);
    };
    slider.addEventListener('pointerup', finishDrag);
    slider.addEventListener('pointercancel', finishDrag);
    slider.addEventListener('click', (event) => event.stopPropagation());
    pop.addEventListener('click', (event) => event.stopPropagation());
    slider.addEventListener('wheel', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const step = event.deltaY < 0 ? 5 : -5;
      localMuted = false;
      const next = clampVol((media.muted ? 0 : getGlobalVolume()) + step);
      setGlobalVolume(next, { persist: true });
      sync(next);
    }, { passive: false });
    slider.addEventListener('keydown', (event) => {
      const cur = media.muted ? 0 : getGlobalVolume();
      let next = null;
      if (event.key === 'ArrowUp' || event.key === 'ArrowRight') next = clampVol(cur + 5);
      else if (event.key === 'ArrowDown' || event.key === 'ArrowLeft') next = clampVol(cur - 5);
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = 100;
      if (next === null) return;
      event.preventDefault();
      event.stopPropagation();
      localMuted = false;
      setGlobalVolume(next, { persist: true });
      sync(next);
    });

    muteBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      if (media.muted) {
        localMuted = false;
        if (getGlobalVolume() === 0) setGlobalVolume(lastNonZeroVolume || 70, { persist: true });
        sync(getGlobalVolume());
      } else {
        localMuted = true;
        sync(getGlobalVolume());
      }
    });

    volumeListeners.add({
      isConnected: () => wrap.isConnected,
      sync: (next) => {
        if (next > 0) localMuted = false;
        sync(next);
      },
    });
    sync(getGlobalVolume());
    return wrap;
  }

  function wireMediaTransport(media, { playBtn, seek, timeEl, customTime = false, speedBtn = null, speeds = null, loopBtn = null, muteBtn, volumeWired = false, onPlayChange, onTimeSync }) {
    activePlayers.add(media);
    let speedIdx = 0;
    let scrubbing = false;
    const syncTime = () => {
      const cur = media.currentTime || 0;
      const dur = Number.isFinite(media.duration) && media.duration > 0 ? media.duration : 0;
      if (!customTime) timeEl.textContent = dur ? `${formatTime(cur)} / ${formatTime(dur)}` : formatTime(cur);
      if (!scrubbing && seek) {
        const pct = dur ? Math.min(100, Math.max(0, (cur / dur) * 100)) : 0;
        seek.value = String(Math.round(pct * 10));
        seek.style.setProperty('--p', `${pct.toFixed(2)}%`);
      }
      onTimeSync?.(cur, dur);
    };
    const syncPlay = () => {
      const playing = !media.paused && !media.ended;
      playBtn.innerHTML = playing ? ICONS.pause : ICONS.play;
      playBtn.title = playing ? 'Pause' : 'Play';
      playBtn.setAttribute('aria-label', playing ? 'Pause' : 'Play');
      playBtn.classList.toggle('is-playing', playing);
      onPlayChange?.(playing);
    };
    const togglePlay = () => {
      if (media.paused || media.ended) {
        pauseOthers(media);
        void media.play().catch(() => {});
      } else {
        media.pause();
      }
    };
    playBtn.addEventListener('click', (event) => { event.stopPropagation(); togglePlay(); });
    if (seek) {
      seek.addEventListener('input', () => {
        scrubbing = true;
        const pct = Number(seek.value) / 10;
        seek.style.setProperty('--p', `${pct.toFixed(2)}%`);
        if (Number.isFinite(media.duration) && media.duration > 0) {
          media.currentTime = (pct / 100) * media.duration;
          if (!customTime) timeEl.textContent = `${formatTime(media.currentTime)} / ${formatTime(media.duration)}`;
          onTimeSync?.(media.currentTime, media.duration);
        }
      });
      seek.addEventListener('change', () => { scrubbing = false; syncTime(); });
    }
    if (speedBtn && speeds?.length) {
      speedBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        speedIdx = (speedIdx + 1) % speeds.length;
        const rate = speeds[speedIdx];
        media.playbackRate = rate;
        speedBtn.textContent = `${rate}×`;
        speedBtn.classList.toggle('is-active', rate !== 1);
        speedBtn.title = `Playback speed (${rate}×)`;
      });
    }
    if (loopBtn) {
      loopBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        media.loop = !media.loop;
        loopBtn.setAttribute('aria-pressed', String(media.loop));
        loopBtn.classList.toggle('is-active', media.loop);
      });
    }
    if (!volumeWired && muteBtn) {
      muteBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        media.muted = !media.muted;
        muteBtn.innerHTML = media.muted ? ICONS.muted : ICONS.volume;
        muteBtn.setAttribute('aria-pressed', String(media.muted));
        muteBtn.title = media.muted ? 'Unmute' : 'Mute';
        muteBtn.classList.toggle('is-active', media.muted);
      });
    }
    media.addEventListener('loadedmetadata', syncTime);
    media.addEventListener('durationchange', syncTime);
    media.addEventListener('timeupdate', syncTime);
    media.addEventListener('play', () => { pauseOthers(media); syncPlay(); });
    media.addEventListener('pause', syncPlay);
    media.addEventListener('ended', () => { syncPlay(); syncTime(); });
    syncPlay();
    syncTime();
    return { togglePlay, syncTime };
  }

  function renderAudio(card, reply, { openFile, onDownload, onAnswerRange, onExpand, onTranscode }: InlineMediaHooks) {
    const name = card.dataset.label || reply.name || 'Audio';
    const filePath = reply.path || card.dataset.path;
    const audio = document.createElement('audio');
    audio.preload = 'metadata';
    audio.src = reply.uri;

    const playBtn = iconBtn('media-play', 'Play', ICONS.play);
    const main = el('div', 'media-audio-main');
    const top = el('div', 'media-audio-top');
    const title = el('span', 'chat-media-name', name);
    title.title = name;
    const timeEl = el('span', 'media-time', '0:00');
    const speedBtn = el('button', 'media-pill media-speed', '1×');
    speedBtn.type = 'button'; speedBtn.title = 'Playback speed'; speedBtn.setAttribute('aria-label', 'Playback speed');
    top.append(title, timeEl, speedBtn);

    const actions = el('div', 'media-actions');
    const loopBtn = iconBtn('media-icon-btn media-loop', 'Loop', ICONS.loop);
    loopBtn.setAttribute('aria-pressed', 'false');
    const muteBtn = iconBtn('media-icon-btn media-mute', 'Mute', ICONS.volume);
    muteBtn.setAttribute('aria-pressed', 'false');
    const volControl = buildVolumeControl(audio, muteBtn);
    const popout = iconBtn('chat-media-popout', `Open ${name} in VS Code`, ICONS.popout, () => openFile(filePath));
    actions.append(volControl, loopBtn);
    if (onDownload) actions.append(iconBtn('chat-media-popout chat-media-download', `Download ${name}`, ICONS.download, () => onDownload({ path: filePath, name, uri: reply.uri })));
    actions.append(popout);
    if (onExpand) actions.append(iconBtn('chat-media-popout chat-media-expand', `Expand ${name}`, ICONS.expand, () => {
      audio.pause();
      onExpand();
    }));

    const row = el('div', 'media-scrub-row is-waveform');
    const waveWrap = el('div', 'media-wave-wrap');
    waveWrap.title = 'Click to seek · Drag or use Shift+Left/Right to select a range';
    const waveCanvas = document.createElement('canvas');
    waveCanvas.className = 'media-wave-canvas';
    waveCanvas.setAttribute('aria-hidden', 'true');
    const seek = document.createElement('input');
    seek.type = 'range'; seek.className = 'media-seek media-seek-sr'; seek.min = '0'; seek.max = '1000'; seek.value = '0'; seek.step = '1';
    seek.setAttribute('aria-label', `Seek ${name}. Use Shift+Left or Right to select a range.`);
    waveWrap.append(waveCanvas, seek);
    row.append(waveWrap);

    const rangeBar = el('div', 'media-range-bar');
    rangeBar.hidden = true;
    const rangeLabel = el('span', 'media-range-label');
    const rangePlayBtn = iconBtn('media-range-btn media-range-play', 'Play selected range', ICONS.play);
    const rangeAnswerBtn = el('button', 'media-range-answer');
    rangeAnswerBtn.type = 'button';
    rangeAnswerBtn.innerHTML = `${ICONS.reply}<span>Answer</span>`;
    rangeAnswerBtn.title = 'Quote this audio time range in your reply';
    const rangeClearBtn = iconBtn('media-range-btn media-range-clear', 'Clear range selection', ICONS.close);
    rangeBar.append(rangeLabel, rangePlayBtn, rangeAnswerBtn, rangeClearBtn);

    main.append(top, row, rangeBar);
    card.replaceChildren(audio, playBtn, main, actions);

    let peaks = fallbackPeaks(name, WAVE_BARS);
    let selA = null, selB = null;
    let dragging = false, dragOriginX = 0, dragOriginFrac = 0, dragMoved = false;
    let playingRange = false;
    let rafId = 0;

    const getSelection = () => {
      if (selA == null || selB == null) return null;
      const a = Math.min(selA, selB), b = Math.max(selA, selB);
      return (b - a) >= 0.015 ? [a, b] : null;
    };
    const getDuration = () => (Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0);

    const drawWave = () => {
      const rect = waveWrap.getBoundingClientRect();
      const cssW = Math.max(80, Math.round(rect.width || 240));
      const cssH = Math.max(24, Math.round(rect.height || 30));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (waveCanvas.width !== cssW * dpr || waveCanvas.height !== cssH * dpr) {
        waveCanvas.width = cssW * dpr;
        waveCanvas.height = cssH * dpr;
      }
      const ctx = waveCanvas.getContext('2d');
      if (!ctx) return;
      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, cssW, cssH);

      const cs = getComputedStyle(card);
      const accent = cs.getPropertyValue('--accent').trim() || '#ff6d3f';
      const inkRgb = cs.getPropertyValue('--ink').trim() || '255 255 255';
      const dur = getDuration();
      const progress = dur ? Math.max(0, Math.min(1, (audio.currentTime || 0) / dur)) : 0;
      const sel = getSelection();

      if (sel) {
        const sx = sel[0] * cssW;
        const sw = Math.max(2, (sel[1] - sel[0]) * cssW);
        ctx.fillStyle = accent;
        ctx.globalAlpha = 0.16;
        ctx.fillRect(sx, 1, sw, cssH - 2);
        ctx.globalAlpha = 0.9;
        ctx.fillRect(sx, 1, 1.5, cssH - 2);
        ctx.fillRect(sx + sw - 1.5, 1, 1.5, cssH - 2);
        ctx.globalAlpha = 1;
      }

      const n = peaks.length;
      const step = cssW / n;
      const barW = Math.max(1.5, Math.min(3, step * 0.56));
      const midY = cssH / 2;
      const maxH = cssH - 6;

      for (let i = 0; i < n; i++) {
        const frac = (i + 0.5) / n;
        const h = Math.max(3, peaks[i] * maxH);
        const x = i * step + (step - barW) / 2;
        const y = midY - h / 2;
        const inSel = sel && frac >= sel[0] && frac <= sel[1];
        const played = frac <= progress;
        if (inSel) {
          ctx.fillStyle = accent;
          ctx.globalAlpha = played ? 1 : 0.78;
        } else if (played) {
          ctx.fillStyle = accent;
          ctx.globalAlpha = 0.92;
        } else {
          ctx.fillStyle = `rgb(${inkRgb} / 0.24)`;
          ctx.globalAlpha = 1;
        }
        ctx.beginPath();
        const r = Math.min(barW / 2, h / 2);
        if (ctx.roundRect) ctx.roundRect(x, y, barW, h, r);
        else ctx.rect(x, y, barW, h);
        ctx.fill();
      }

      if (dur && progress > 0) {
        const px = Math.max(1, Math.min(cssW - 1, progress * cssW));
        ctx.globalAlpha = 0.95;
        ctx.fillStyle = `rgb(${inkRgb} / 0.85)`;
        ctx.fillRect(px - 0.75, 1, 1.5, cssH - 2);
      }
      ctx.restore();
    };

    const syncRangeUi = () => {
      const sel = getSelection();
      const dur = getDuration();
      card.classList.toggle('has-range', Boolean(sel));
      if (!sel) {
        rangeBar.hidden = true;
        playingRange = false;
        drawWave();
        return;
      }
      const startSec = dur ? sel[0] * dur : 0;
      const endSec = dur ? sel[1] * dur : 0;
      const span = Math.max(0, endSec - startSec);
      rangeLabel.textContent = dur
        ? `${formatTimePrecise(startSec)} – ${formatTimePrecise(endSec)} · ${span.toFixed(1)}s`
        : `${Math.round(sel[0] * 100)}% – ${Math.round(sel[1] * 100)}%`;
      rangeBar.hidden = false;
      drawWave();
    };

    const clearSelection = () => {
      selA = null; selB = null; playingRange = false;
      syncRangeUi();
    };

    const emitAnswerRange = () => {
      const sel = getSelection();
      if (!sel || !onAnswerRange) return;
      const dur = getDuration();
      const start = dur ? sel[0] * dur : 0;
      const end = dur ? sel[1] * dur : 0;
      onAnswerRange({ path: filePath, name, start, end, duration: dur, startPct: sel[0], endPct: sel[1] });
    };

    seek.addEventListener('keydown', event => {
      if (event.key === 'Escape' && getSelection()) {
        event.preventDefault();
        event.stopPropagation();
        clearSelection();
        return;
      }
      if (!event.shiftKey || event.altKey || event.ctrlKey || event.metaKey ||
          !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      const duration = getDuration();
      if (!duration) return;
      event.preventDefault();
      playingRange = false;
      const current = audio.currentTime / duration;
      selA ??= current;
      selB = Math.max(0, Math.min(1, (selB ?? current) + (event.key === 'ArrowLeft' ? -0.05 : 0.05)));
      audio.currentTime = selB * duration;
      syncRangeUi();
    });

    const fracFromEvent = (event) => {
      const rect = waveWrap.getBoundingClientRect();
      if (!rect.width) return 0;
      return Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    };

    waveWrap.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || event.target === seek) return;
      event.preventDefault();
      event.stopPropagation();
      waveWrap.setPointerCapture?.(event.pointerId);
      dragging = true;
      dragMoved = false;
      dragOriginX = event.clientX;
      dragOriginFrac = fracFromEvent(event);
    });

    waveWrap.addEventListener('pointermove', (event) => {
      if (!dragging) return;
      const frac = fracFromEvent(event);
      if (!dragMoved && Math.abs(event.clientX - dragOriginX) >= 5) {
        dragMoved = true;
        selA = dragOriginFrac;
      }
      if (dragMoved) {
        selB = frac;
        syncRangeUi();
      }
    });

    const endDrag = (event) => {
      if (!dragging) return;
      dragging = false;
      const frac = fracFromEvent(event);
      if (dragMoved) {
        selB = frac;
        const sel = getSelection();
        if (!sel) clearSelection();
        else {
          const dur = getDuration();
          if (dur) audio.currentTime = sel[0] * dur;
          syncRangeUi();
        }
      } else {
        const dur = getDuration();
        if (dur) {
          audio.currentTime = frac * dur;
          playingRange = false;
        }
        drawWave();
      }
    };
    waveWrap.addEventListener('pointerup', endDrag);
    waveWrap.addEventListener('pointercancel', () => {
      if (dragging && dragMoved) clearSelection();
      dragging = false;
    });

    rangePlayBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      const sel = getSelection();
      const dur = getDuration();
      if (!sel || !dur) return;
      playingRange = true;
      audio.currentTime = sel[0] * dur;
      pauseOthers(audio);
      void audio.play().catch(() => {});
    });
    rangeAnswerBtn.addEventListener('click', (event) => { event.stopPropagation(); emitAnswerRange(); });
    rangeClearBtn.addEventListener('click', (event) => { event.stopPropagation(); clearSelection(); });

    const tick = () => {
      rafId = 0;
      if (!card.isConnected) return;
      const sel = getSelection();
      const dur = getDuration();
      if (playingRange && sel && dur && audio.currentTime >= sel[1] * dur) {
        if (audio.loop) audio.currentTime = sel[0] * dur;
        else { audio.pause(); audio.currentTime = sel[0] * dur; playingRange = false; }
      }
      drawWave();
      if (!audio.paused && !audio.ended) rafId = requestAnimationFrame(tick);
    };

    wireMediaTransport(audio, {
      playBtn, seek, timeEl, speedBtn, speeds: AUDIO_SPEEDS, loopBtn, muteBtn, volumeWired: true,
      onPlayChange: (playing) => {
        card.classList.toggle('is-playing', playing);
        if (playing && !rafId) rafId = requestAnimationFrame(tick);
        if (!playing) { playingRange = false; drawWave(); }
      },
      onTimeSync: () => {
        if (getSelection()) syncRangeUi();
        else drawWave();
      },
    });
    let transcodeTried = Boolean(reply.convertedFormat);
    audio.addEventListener('error', () => {
      if (!transcodeTried && onTranscode && filePath) {
        transcodeTried = true;
        timeEl.textContent = 'Converting…';
        void Promise.resolve(onTranscode(filePath)).then((next) => {
          if (!card.isConnected) return;
          if (next && !next.error && next.uri && next.uri !== audio.src) {
            card.classList.remove('is-error');
            card._preview = next;
            audio.src = next.uri;
            audio.load();
            void decodeWaveform(next.uri, WAVE_BARS).then((decoded) => {
              if (!card.isConnected || !decoded) return;
              peaks = decoded;
              card.classList.add('has-decoded-wave');
              drawWave();
            });
            return;
          }
          card.classList.add('is-error');
          timeEl.textContent = 'Unavailable';
        }).catch(() => {
          if (!card.isConnected) return;
          card.classList.add('is-error');
          timeEl.textContent = 'Unavailable';
        });
        return;
      }
      card.classList.add('is-error');
      timeEl.textContent = 'Unavailable';
    });

    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(() => drawWave());
      ro.observe(waveWrap);
    }
    requestAnimationFrame(drawWave);
    void decodeWaveform(reply.uri, WAVE_BARS).then((decoded) => {
      if (!card.isConnected || !decoded) return;
      peaks = decoded;
      card.classList.add('has-decoded-wave');
      drawWave();
    });
  }

  function renderVideoPoster(card, reply, hooks: InlineMediaHooks) {
    const { openFile, onExpand, onFullscreen, onLoadVideo } = hooks;
    const name = card.dataset.label || reply.name || 'Video';
    const filePath = reply.path || card.dataset.path;
    const dur = Number(reply.probe?.duration) || 0;
    const w = Number(reply.probe?.width) || 0;
    const h = Number(reply.probe?.height) || 0;
    if (w > 0 && h > 0) card.dataset.previewRatio = (w / h).toFixed(3);

    card.classList.remove('is-playing', 'has-started', 'is-error');
    card._unloadVideoToPoster = null;

    const stage = el('div', 'chat-video-stage is-poster');
    if (reply.posterUri) {
      const img = document.createElement('img');
      img.className = 'chat-video-poster';
      img.src = reply.posterUri;
      img.alt = name;
      img.decoding = 'async';
      img.loading = 'lazy';
      img.draggable = false;
      stage.append(img);
    }
    const overlay = iconBtn('chat-video-overlay', `Play ${name}`, ICONS.play);
    stage.append(overlay);

    const badgeParts = [dur > 0 ? formatTime(dur) : '', formatBytes(reply.size)].filter(Boolean);
    if (badgeParts.length) {
      const badge = el('span', 'chat-video-dur-badge', badgeParts.join(' · '));
      stage.append(badge);
    }

    const actions = el('div', 'chat-video-poster-actions');
    if (onFullscreen) {
      actions.append(iconBtn('media-icon-btn media-fullscreen', `Fullscreen ${name} (F)`, ICONS.fullscreen, () => {
        onFullscreen({ kind: 'video', path: filePath, name, uri: reply.uri || '', fps: Number(reply.fps || reply.probe?.fps) || 30 });
      }));
    } else if (onExpand) {
      actions.append(iconBtn('media-icon-btn media-expand', `Expand ${name}`, ICONS.expand, () => onExpand()));
    }
    if (actions.childElementCount) stage.append(actions);

    let loading = false;
    const activate = async () => {
      if (loading || !card.isConnected) return;
      unloadOtherVideos(card);
      if (reply.uri) {
        renderVideoPlayer(card, reply, hooks, { autoPlay: true });
        return;
      }
      if (!onLoadVideo || !filePath) {
        openFile?.(filePath);
        return;
      }
      loading = true;
      overlay.classList.add('is-loading');
      overlay.setAttribute('aria-busy', 'true');
      try {
        const full = await onLoadVideo(filePath);
        if (!card.isConnected) return;
        if (full && !full.error && full.uri) {
          const merged = { ...reply, ...full, deferredVideo: false, posterUri: reply.posterUri || full.posterUri };
          card._preview = merged;
          renderVideoPlayer(card, merged, hooks, { autoPlay: true });
          return;
        }
        card.classList.add('is-error');
      } finally {
        loading = false;
        overlay.classList.remove('is-loading');
        overlay.removeAttribute('aria-busy');
      }
    };
    stage.addEventListener('click', (event) => {
      if ((event.target as Element | null)?.closest?.('.chat-video-poster-actions')) return;
      event.stopPropagation();
      void activate();
    });
    stage.addEventListener('dblclick', (event) => {
      event.stopPropagation();
      if (onFullscreen) {
        onFullscreen({ kind: 'video', path: filePath, name, uri: reply.uri || '', fps: Number(reply.fps || reply.probe?.fps) || 30 });
      } else if (onExpand) onExpand();
      else openFile?.(filePath);
    });

    card.replaceChildren(stage);
  }

  function renderVideo(card, reply, hooks: InlineMediaHooks) {
    if (reply.deferredVideo || !reply.uri) {
      renderVideoPoster(card, reply, hooks);
      return;
    }
    if (reply.posterUri) {
      renderVideoPoster(card, reply, hooks);
      return;
    }
    renderVideoPlayer(card, reply, hooks, { autoPlay: false });
  }

  function renderVideoPlayer(card, reply, hooks: InlineMediaHooks, { autoPlay = false } = {}) {
    const { openFile, onExpand, onFullscreen, onAnswerRange } = hooks;
    const name = card.dataset.label || reply.name || 'Video';
    const filePath = reply.path || card.dataset.path;
    const fps = Number(reply.fps || reply.probe?.fps) > 0 ? Number(reply.fps || reply.probe?.fps) : 30;
    const frameStep = 1 / fps;

    unloadOtherVideos(card);
    activeVideoCards.add(card);
    card.classList.remove('is-playing', 'has-started');
    const stage = el('div', 'chat-video-stage');
    const video = document.createElement('video');
    video.preload = autoPlay ? 'auto' : 'metadata';
    video.playsInline = true;
    video.crossOrigin = 'anonymous';
    if (reply.posterUri) video.poster = reply.posterUri;
    video.src = reply.uri;
    const overlay = iconBtn('chat-video-overlay', `Play ${name}`, ICONS.play);
    stage.append(video, overlay);

    const controls = el('div', 'media-controls');
    const playBtn = iconBtn('media-icon-btn media-play-sm', 'Play (Space / K)', ICONS.play);

    const scrubWrap = el('div', 'media-video-scrub');
    scrubWrap.title = 'Click to seek · Left/Right (±5s) · J/L (±10s) · , / . frame step · Shift+Drag to quote a range';
    const seek = document.createElement('input');
    seek.type = 'range'; seek.className = 'media-seek'; seek.min = '0'; seek.max = '1000'; seek.value = '0'; seek.step = '1';
    seek.setAttribute('aria-label', `Seek ${name}. Use arrow keys or J and L to seek, comma or period to step frames, Shift+Left or Right to select a range.`);
    const rangeHighlight = el('span', 'media-video-range-fill');
    rangeHighlight.hidden = true;
    scrubWrap.append(rangeHighlight, seek);

    const timeEl = el('span', 'media-time');
    const timeCurEl = el('span', 'media-time-cur', '0:00');
    const timeSepEl = el('span', 'media-time-sep', '/');
    const timeDurEl = el('span', 'media-time-dur', '0:00');
    timeSepEl.hidden = true;
    timeDurEl.hidden = true;
    timeEl.append(timeCurEl, timeSepEl, timeDurEl);
    const muteBtn = iconBtn('media-icon-btn media-mute', 'Mute (M)', ICONS.volume);
    muteBtn.setAttribute('aria-pressed', 'false');
    const volControl = buildVolumeControl(video, muteBtn);
    controls.append(playBtn, scrubWrap, timeEl, volControl);

    const openFullscreen = () => {
      if (onFullscreen) {
        const wasPlaying = !video.paused;
        video.pause();
        onFullscreen({
          kind: 'video',
          path: filePath,
          name,
          uri: reply.uri,
          fps,
          playback: {
            path: filePath,
            currentTime: video.currentTime || 0,
            playing: wasPlaying,
            playbackRate: video.playbackRate || 1,
            muted: video.muted,
            volume: video.volume,
            loop: video.loop,
          },
        });
      } else if (onExpand) {
        video.pause();
        onExpand();
      } else {
        openFile(filePath);
      }
    };
    if (onFullscreen) {
      const fsBtn = iconBtn('media-icon-btn media-fullscreen', `Fullscreen ${name} (F)`, ICONS.fullscreen, openFullscreen);
      controls.append(fsBtn);
    } else if (onExpand) {
      controls.append(iconBtn('media-icon-btn media-expand', `Expand ${name}`, ICONS.expand, openFullscreen));
    }

    const rangeBar = el('div', 'media-range-bar');
    rangeBar.hidden = true;
    const rangeLabel = el('span', 'media-range-label');
    const rangePlayBtn = iconBtn('media-range-btn media-range-play', 'Play selected range', ICONS.play);
    const rangeAnswerBtn = el('button', 'media-range-answer');
    rangeAnswerBtn.type = 'button';
    rangeAnswerBtn.innerHTML = `${ICONS.reply}<span>Answer</span>`;
    rangeAnswerBtn.title = 'Quote this video time range in your reply';
    const rangeClearBtn = iconBtn('media-range-btn media-range-clear', 'Clear range', ICONS.close);
    rangeBar.append(rangePlayBtn, rangeLabel, rangeAnswerBtn, rangeClearBtn);

    let selA = null, selB = null, playingRange = false;
    const getDuration = () => (Number.isFinite(video.duration) && video.duration > 0 ? video.duration : (Number(reply.probe?.duration) || 0));
    const getSelection = () => {
      if (selA === null || selB === null) return null;
      const a = Math.max(0, Math.min(1, Math.min(selA, selB)));
      const b = Math.max(0, Math.min(1, Math.max(selA, selB)));
      return b - a >= 0.008 ? [a, b] : null;
    };
    const syncRangeUi = () => {
      const sel = getSelection();
      if (!sel) {
        rangeBar.hidden = true;
        rangeHighlight.hidden = true;
        return;
      }
      const dur = getDuration();
      rangeHighlight.hidden = false;
      rangeHighlight.style.left = `${(sel[0] * 100).toFixed(2)}%`;
      rangeHighlight.style.width = `${((sel[1] - sel[0]) * 100).toFixed(2)}%`;
      rangeBar.hidden = false;
      rangeLabel.textContent = dur
        ? `[${formatTimePrecise(sel[0] * dur)}–${formatTimePrecise(sel[1] * dur)}] (${Math.max(0.1, (sel[1] - sel[0]) * dur).toFixed(1)}s)`
        : `${Math.round(sel[0] * 100)}%–${Math.round(sel[1] * 100)}%`;
    };
    const clearSelection = () => { selA = selB = null; playingRange = false; syncRangeUi(); };
    const stepBy = (deltaFrames) => {
      video.pause();
      const dur = getDuration();
      video.currentTime = Math.max(0, Math.min(dur || Infinity, (video.currentTime || 0) + deltaFrames * frameStep));
    };
    const seekBy = (deltaSec) => {
      const dur = getDuration();
      video.currentTime = Math.max(0, Math.min(dur || Infinity, (video.currentTime || 0) + deltaSec));
    };

    seek.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && getSelection()) { event.preventDefault(); clearSelection(); return; }
      if (event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
        const dur = getDuration();
        if (!dur) return;
        event.preventDefault();
        event.stopPropagation();
        playingRange = false;
        const cur = (video.currentTime || 0) / dur;
        selA ??= cur;
        selB = Math.max(0, Math.min(1, (selB ?? cur) + (event.key === 'ArrowLeft' ? -0.04 : 0.04)));
        video.currentTime = selB * dur;
        syncRangeUi();
      }
    });

    let draggingRange = false;
    const fracFromPointer = (event) => {
      const rect = scrubWrap.getBoundingClientRect();
      return rect.width ? Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) : 0;
    };
    scrubWrap.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || !event.shiftKey) return;
      event.preventDefault();
      event.stopPropagation();
      draggingRange = true;
      selA = selB = fracFromPointer(event);
      scrubWrap.setPointerCapture?.(event.pointerId);
      syncRangeUi();
    });
    scrubWrap.addEventListener('pointermove', (event) => {
      if (!draggingRange) return;
      selB = fracFromPointer(event);
      syncRangeUi();
    });
    scrubWrap.addEventListener('pointerup', (event) => {
      if (!draggingRange) return;
      draggingRange = false;
      selB = fracFromPointer(event);
      const sel = getSelection();
      if (!sel) clearSelection();
      else {
        const dur = getDuration();
        if (dur) video.currentTime = sel[0] * dur;
        syncRangeUi();
      }
    });

    rangePlayBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      const sel = getSelection();
      const dur = getDuration();
      if (!sel || !dur) return;
      playingRange = true;
      video.currentTime = sel[0] * dur;
      pauseOthers(video);
      void video.play().catch(() => {});
    });
    rangeAnswerBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      const sel = getSelection();
      if (!sel || !onAnswerRange) return;
      const dur = getDuration();
      onAnswerRange({
        kind: 'video',
        path: filePath,
        name,
        start: dur ? sel[0] * dur : 0,
        end: dur ? sel[1] * dur : 0,
        duration: dur,
        startPct: sel[0],
        endPct: sel[1],
      });
    });
    rangeClearBtn.addEventListener('click', (event) => { event.stopPropagation(); clearSelection(); });

    let transcriptWrap = null;
    const wordButtons = [];
    const words = Array.isArray(reply.transcript?.words) ? reply.transcript.words : [];
    if (words.length) {
      transcriptWrap = el('div', 'media-video-transcript');
      transcriptWrap.setAttribute('aria-label', `Word transcript for ${name}`);
      for (const item of words.slice(0, 400)) {
        const btn = el('button', 'media-transcript-word', item.word);
        btn.type = 'button';
        btn.dataset.start = String(item.start);
        btn.dataset.end = String(item.end);
        btn.title = `${formatTimePrecise(item.start)} — click to seek`;
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          video.currentTime = Number(item.start) || 0;
        });
        wordButtons.push({ btn, start: Number(item.start) || 0, end: Number(item.end) || 0 });
        transcriptWrap.append(btn, document.createTextNode(' '));
      }
    }

    card._videoEl = video;
    card.tabIndex = 0;
    const children = [stage, controls, rangeBar];
    if (transcriptWrap) children.push(transcriptWrap);
    card.replaceChildren(...children);

    const { togglePlay } = wireMediaTransport(video, {
      playBtn, seek, timeEl, customTime: true, muteBtn, volumeWired: true,
      onPlayChange: (playing) => {
        card.classList.toggle('is-playing', playing);
        if (playing) card.classList.add('has-started');
      },
      onTimeSync: (cur, dur) => {
        timeCurEl.textContent = formatTime(cur);
        if (dur) {
          timeSepEl.hidden = false;
          timeDurEl.hidden = false;
          timeDurEl.textContent = formatTime(dur);
          timeEl.title = `${formatTimePrecise(cur)} / ${formatTimePrecise(dur)}`;
        } else {
          timeSepEl.hidden = true;
          timeDurEl.hidden = true;
          timeEl.title = formatTimePrecise(cur);
        }
        const sel = getSelection();
        if (playingRange && sel && dur && cur >= sel[1] * dur) {
          if (video.loop) video.currentTime = sel[0] * dur;
          else { video.pause(); video.currentTime = sel[0] * dur; playingRange = false; }
        }
        if (wordButtons.length) {
          for (const w of wordButtons) {
            const active = cur >= w.start && cur <= Math.max(w.end, w.start + 0.15);
            w.btn.classList.toggle('is-active', active);
          }
        }
      },
    });
    video.addEventListener('ended', () => {
      if (!video.loop) card.classList.remove('has-started');
    });
    stage.addEventListener('click', (event) => {
      event.stopPropagation();
      card.focus({ preventScroll: true });
      togglePlay();
    });
    stage.addEventListener('dblclick', (event) => {
      event.stopPropagation();
      openFullscreen();
    });
    if (card._videoKeyHandler) card.removeEventListener('keydown', card._videoKeyHandler);
    card._videoKeyHandler = (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest?.('input:not([type="range"]), textarea, [contenteditable]')) return;
      const inVolSlider = Boolean(target?.closest?.('.media-vol-slider'));
      const key = event.key;
      if ((key === ' ' && !target?.closest?.('button')) || key === 'k' || key === 'K') {
        event.preventDefault();
        togglePlay();
        return;
      }
      if (key === 'j' || key === 'J') { event.preventDefault(); seekBy(-10); return; }
      if (key === 'l' || key === 'L') { event.preventDefault(); seekBy(10); return; }
      if (!inVolSlider && !event.shiftKey && key === 'ArrowLeft') { event.preventDefault(); seekBy(-5); return; }
      if (!inVolSlider && !event.shiftKey && key === 'ArrowRight') { event.preventDefault(); seekBy(5); return; }
      if (key === ',' || key === '<') { event.preventDefault(); stepBy(-1); return; }
      if (key === '.' || key === '>') { event.preventDefault(); stepBy(1); return; }
      if (key === 'm' || key === 'M') { event.preventDefault(); muteBtn.click(); return; }
      if (key === 'f' || key === 'F') { event.preventDefault(); openFullscreen(); return; }
    };
    card.addEventListener('keydown', card._videoKeyHandler);
    video.addEventListener('error', () => {
      card.classList.add('is-error');
      timeEl.textContent = reply.needsFfmpeg ? 'Needs ffmpeg' : 'Unavailable';
      if (reply.needsFfmpeg) timeEl.title = 'Install ffmpeg so Clanker can convert this video into a format VS Code can play.';
    });
    card._unloadVideoToPoster = () => {
      if (card._videoKeyHandler) {
        card.removeEventListener('keydown', card._videoKeyHandler);
        card._videoKeyHandler = null;
      }
      cleanupCardMedia(card);
      renderVideoPoster(card, reply, hooks);
    };
    offscreenVideoObserver?.observe(card);
    if (autoPlay) {
      pauseOthers(video);
      void video.play().catch(() => {});
    }
  }

  function renderOtio(card, reply, { openFile, onImportOtio }: InlineMediaHooks) {
    const summary = reply.otio;
    if (!summary || !summary.ok) return false;
    const name = summary.name || card.dataset.label || reply.name || 'Timeline.otio';
    const filePath = reply.path || card.dataset.path;

    const head = el('div', 'chat-media-head');
    const badge = el('span', 'cad-format-badge otio-badge', 'OTIO');
    const title = el('span', 'chat-media-name', name);
    title.title = name;
    const metaParts = [
      `${summary.videoTracks}V · ${summary.audioTracks}A`,
      `${summary.clipCount} ${summary.clipCount === 1 ? 'clip' : 'clips'}`,
      summary.durationSec ? formatTimePrecise(summary.durationSec) : '',
      summary.fps ? `${summary.fps}fps` : '',
    ].filter(Boolean);
    const meta = el('span', 'chat-media-meta', metaParts.join(' · '));
    const actions = el('div', 'media-actions');
    if (onImportOtio) {
      const remotionBtn = el('button', 'media-pill', 'Remotion');
      remotionBtn.type = 'button';
      remotionBtn.title = 'Insert Remotion OTIO import command into composer';
      remotionBtn.addEventListener('click', (e) => { e.stopPropagation(); onImportOtio({ path: filePath, name }); });
      actions.append(remotionBtn);
    }
    const openNleBtn = el('button', 'media-pill', 'Open NLE');
    openNleBtn.type = 'button';
    openNleBtn.title = 'Open timeline file in default app / editor';
    openNleBtn.addEventListener('click', (e) => { e.stopPropagation(); openFile(filePath); });
    actions.append(openNleBtn);
    head.append(badge, title, meta, actions);

    const tracksWrap = el('div', 'otio-tracks');
    const totalDur = Math.max(0.1, summary.durationSec || 1);
    for (const track of (summary.tracks || []).slice(0, 6)) {
      const row = el('div', 'otio-track-row');
      const label = el('span', 'otio-track-label', track.name);
      const bar = el('div', 'otio-track-bar');
      const trackClips = (summary.clips || []).filter((c) => c.track === track.name).slice(0, 24);
      for (const clip of trackClips) {
        const seg = el('span', `otio-clip-seg${/audio/i.test(track.kind) ? ' is-audio' : ''}${clip.missing ? ' is-missing' : ''}`);
        seg.style.left = `${Math.min(99, (clip.startSec / totalDur) * 100).toFixed(2)}%`;
        seg.style.width = `${Math.max(1.5, Math.min(100, (clip.durationSec / totalDur) * 100)).toFixed(2)}%`;
        seg.title = `${clip.name} (${formatTimePrecise(clip.durationSec)})${clip.missing ? ' — missing media' : ''}`;
        bar.append(seg);
      }
      row.append(label, bar);
      tracksWrap.append(row);
    }

    const warnings = [];
    if (summary.missingMedia?.length) {
      warnings.push(`${summary.missingMedia.length} missing media ref${summary.missingMedia.length === 1 ? '' : 's'}`);
    }
    if (summary.bakedEffects?.length) {
      warnings.push(`${summary.bakedEffects.length} prerendered/baked layer${summary.bakedEffects.length === 1 ? '' : 's'}`);
    }
    const nodes = [head, tracksWrap];
    if (warnings.length) {
      const warnEl = el('div', 'otio-warnings', warnings.join(' · '));
      nodes.push(warnEl);
    }
    card.replaceChildren(...nodes);
    return true;
  }

  function renderDocument(card, reply, { openFile, onExpand }: InlineMediaHooks) {
    const office = card.dataset.mediaKind === 'office';
    const format = office ? card.dataset.ext.toUpperCase() : 'PDF';
    const name = card.dataset.label || reply.name || 'Document';
    const filePath = reply.path || card.dataset.path;

    if (office) {
      const openViewer = () => (onExpand ? onExpand() : openFile(filePath));
      const thumb = el('button', 'chat-pdf-thumb');
      thumb.type = 'button';
      thumb.setAttribute('aria-label', `Preview ${name}`);
      thumb.append(el('span', 'chat-pdf-badge', format));
      thumb.addEventListener('click', (event) => { event.stopPropagation(); openViewer(); });

      const info = el('button', 'chat-pdf-info');
      info.type = 'button';
      const title = el('span', 'chat-media-name', name);
      title.title = name;
      const meta = el('span', 'chat-media-meta', [format, 'Read-only preview', formatBytes(reply.size)].filter(Boolean).join(' · '));
      info.append(title, meta);
      info.addEventListener('click', (event) => { event.stopPropagation(); openViewer(); });

      const actions = el('div', 'media-actions');
      actions.append(iconBtn('chat-media-popout chat-media-expand', `Enlarge ${name}`, ICONS.expand, openViewer));
      card.replaceChildren(thumb, info, actions);
      return;
    }

    // PDF sheet: renders directly as a crisp A4 / true-aspect page sheet with inline left/right swiping
    // and only a single Enlarge button visible. Clicking opens the enlarged preview on the current page.
    let currentPage = Math.max(1, Math.round(Number(card._pdfPage) || 1));
    let numPages = 1;
    let renderToken = 0;
    const openAtCurrentPage = () => {
      card._pdfPage = currentPage;
      if (onExpand) onExpand({ pageNumber: currentPage });
      else openFile(filePath);
    };

    const sheet = el('div', 'chat-pdf-sheet');
    sheet.tabIndex = 0;
    sheet.setAttribute('role', 'group');
    sheet.setAttribute('aria-label', `${name}, page ${currentPage}`);

    const track = el('div', 'chat-pdf-sheet-track');
    const img = document.createElement('img');
    img.className = 'chat-pdf-sheet-img';
    img.alt = `${name} page ${currentPage}`;
    img.draggable = false;
    img.hidden = true;
    const fallbackBadge = el('span', 'chat-pdf-badge', 'PDF');
    track.append(fallbackBadge, img);

    const expandBtn = iconBtn('chat-pdf-expand', `Enlarge ${name}`, ICONS.expand, openAtCurrentPage);

    const prevBtn = iconBtn('chat-pdf-nav is-prev', 'Previous page', ICONS.stepBack, () => {
      if (currentPage > 1) void showPage(currentPage - 1, -1);
    });
    const nextBtn = iconBtn('chat-pdf-nav is-next', 'Next page', ICONS.stepFwd, () => {
      if (currentPage < numPages) void showPage(currentPage + 1, 1);
    });
    prevBtn.hidden = true;
    nextBtn.hidden = true;

    const pagePill = el('span', 'chat-pdf-page-pill');
    pagePill.hidden = true;
    pagePill.setAttribute('aria-live', 'polite');

    sheet.append(track, expandBtn, prevBtn, nextBtn, pagePill);
    card.replaceChildren(sheet);

    const syncChrome = () => {
      card._pdfPage = currentPage;
      card.dataset.page = String(currentPage);
      card.dataset.pages = String(numPages);
      sheet.setAttribute('aria-label', numPages > 1 ? `${name}, page ${currentPage} of ${numPages}. Swipe left or right to change pages.` : `${name}, page 1`);
      const multi = numPages > 1;
      sheet.classList.toggle('is-multipage', multi);
      pagePill.hidden = !multi;
      if (multi) pagePill.textContent = `${currentPage} / ${numPages}`;
      prevBtn.hidden = !multi;
      nextBtn.hidden = !multi;
      prevBtn.disabled = currentPage <= 1;
      nextBtn.disabled = currentPage >= numPages;
    };

    const renderWidthPx = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const cssW = Math.max(280, Math.round(sheet.clientWidth || 300));
      return Math.max(720, Math.min(1200, Math.round(cssW * dpr * 1.2)));
    };

    const showPage = async (pageNum: number, direction = 0) => {
      const req = ++renderToken;
      const clamped = Math.max(1, Math.min(pageNum, Math.max(1, numPages)));
      currentPage = clamped;
      syncChrome();
      const renderer = window.attachmentPdf?.renderSheetPage;
      if (!renderer || !reply.uri) return;
      sheet.classList.add('is-rendering');
      try {
        const wPx = renderWidthPx();
        const shot = await renderer(reply.uri, clamped, wPx);
        if (!card.isConnected || req !== renderToken || !shot?.uri) return;
        numPages = Math.max(1, Number(shot.numPages) || 1);
        currentPage = Math.max(1, Math.min(shot.pageNumber || clamped, numPages));
        if (shot.width > 0 && shot.height > 0) {
          sheet.style.aspectRatio = `${shot.width} / ${shot.height}`;
          card.classList.toggle('is-landscape', shot.width > shot.height * 1.05);
        }
        img.src = shot.uri;
        img.alt = `${name} page ${currentPage}${numPages > 1 ? ` of ${numPages}` : ''}`;
        img.hidden = false;
        fallbackBadge.hidden = true;
        sheet.classList.add('has-page');
        syncChrome();
        if (direction !== 0) {
          track.classList.remove('is-flip-next', 'is-flip-prev');
          void track.offsetWidth;
          track.classList.add(direction > 0 ? 'is-flip-next' : 'is-flip-prev');
        }
        // Quietly warm the next page so swiping forward feels instant.
        if (currentPage < numPages) void renderer(reply.uri, currentPage + 1, wPx).catch(() => {});
      } catch {
        // Keep fallback badge cleanly visible if PDF cannot be rasterized
      } finally {
        if (req === renderToken) sheet.classList.remove('is-rendering');
      }
    };

    // Swipe left/right on touch or mouse drag; a plain click/tap opens the enlarged preview on the current page.
    let swipeId: number | null = null;
    let startX = 0;
    let startY = 0;
    let swipeDx = 0;
    let lockedAxis: '' | 'x' | 'y' = '';
    let suppressNextClick = false;
    const resetDrag = () => {
      swipeId = null;
      swipeDx = 0;
      lockedAxis = '';
      track.classList.remove('is-dragging');
      track.style.transform = '';
    };
    sheet.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 && event.pointerType !== 'touch') return;
      if ((event.target as Element | null)?.closest?.('button')) return;
      swipeId = event.pointerId;
      startX = event.clientX;
      startY = event.clientY;
      swipeDx = 0;
      lockedAxis = '';
    });
    sheet.addEventListener('pointermove', (event) => {
      if (swipeId === null || event.pointerId !== swipeId) return;
      const dx = event.clientX - startX;
      const dy = event.clientY - startY;
      if (!lockedAxis && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) {
        if (Math.abs(dx) > Math.abs(dy) * 1.15 && numPages > 1) {
          lockedAxis = 'x';
          track.classList.add('is-dragging');
          try { sheet.setPointerCapture?.(event.pointerId); } catch {}
        } else {
          lockedAxis = 'y';
          resetDrag();
          return;
        }
      }
      if (lockedAxis === 'x') {
        swipeDx = dx;
        const atEdge = (dx > 0 && currentPage <= 1) || (dx < 0 && currentPage >= numPages);
        const visualDx = atEdge ? dx * 0.25 : Math.max(-90, Math.min(90, dx * 0.55));
        track.style.transform = `translateX(${visualDx.toFixed(1)}px)`;
      }
    });
    const finishSwipe = (event) => {
      if (swipeId === null || event.pointerId !== swipeId) return;
      const dx = swipeDx;
      const wasX = lockedAxis === 'x';
      resetDrag();
      if (wasX) {
        suppressNextClick = true;
        setTimeout(() => { suppressNextClick = false; }, 80);
        if (dx <= -34 && currentPage < numPages) void showPage(currentPage + 1, 1);
        else if (dx >= 34 && currentPage > 1) void showPage(currentPage - 1, -1);
      }
    };
    sheet.addEventListener('pointerup', finishSwipe);
    sheet.addEventListener('pointercancel', resetDrag);
    sheet.addEventListener('click', (event) => {
      if (suppressNextClick) return;
      if ((event.target as Element | null)?.closest?.('button')) return;
      event.stopPropagation();
      openAtCurrentPage();
    });
    let lastWheelTurn = 0;
    sheet.addEventListener('wheel', (event) => {
      if (numPages <= 1) return;
      if (Math.abs(event.deltaX) < 24 || Math.abs(event.deltaX) <= Math.abs(event.deltaY) * 1.4) return;
      event.preventDefault();
      const now = Date.now();
      if (now - lastWheelTurn < 320) return;
      lastWheelTurn = now;
      if (event.deltaX > 0 && currentPage < numPages) void showPage(currentPage + 1, 1);
      else if (event.deltaX < 0 && currentPage > 1) void showPage(currentPage - 1, -1);
    }, { passive: false });
    sheet.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowRight' && currentPage < numPages) { event.preventDefault(); void showPage(currentPage + 1, 1); }
      else if (event.key === 'ArrowLeft' && currentPage > 1) { event.preventDefault(); void showPage(currentPage - 1, -1); }
      else if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openAtCurrentPage(); }
    });

    if (window.attachmentPdf?.renderSheetPage && reply.uri) {
      void showPage(currentPage);
    } else if (window.attachmentPdf?.thumbnail && reply.uri) {
      void window.attachmentPdf.thumbnail(reply.uri).then((shot) => {
        if (!card.isConnected || !shot?.uri) return;
        numPages = Math.max(1, Number(shot.pages) || 1);
        img.src = shot.uri;
        img.hidden = false;
        fallbackBadge.hidden = true;
        sheet.classList.add('has-page');
        syncChrome();
      }).catch(() => {});
    }
  }

  function renderTable(card, reply, { openFile, onDownload, onExpand }: InlineMediaHooks) {
    const name = card.dataset.label || reply.name || 'Table';
    const filePath = reply.path || card.dataset.path;
    const parsed = parseTableSnippet(reply.text || '', name, { maxRows: 4, maxCols: 6 });
    if (!parsed) return false;
    const openViewer = onExpand || (() => openFile(filePath));

    const head = el('div', 'chat-media-head');
    const tableIco = el('span', 'media-table-ico');
    tableIco.innerHTML = ICONS.table;
    const title = el('span', 'chat-media-name', name);
    title.title = name;
    const rowLabel = `${parsed.totalRows}${reply.truncated ? '+' : ''} ${parsed.totalRows === 1 && !reply.truncated ? 'row' : 'rows'}`;
    const colLabel = `${parsed.totalCols} ${parsed.totalCols === 1 ? 'col' : 'cols'}`;
    const meta = el('span', 'chat-media-meta', `${colLabel} · ${rowLabel}`);
    const actions = el('div', 'media-actions');
    if (onDownload) actions.append(iconBtn('chat-media-popout chat-media-download', `Download ${name}`, ICONS.download, () => onDownload({ path: filePath, name, uri: reply.uri })));
    const popout = iconBtn('chat-media-popout', `Open ${name} in VS Code`, ICONS.popout, () => openFile(filePath));
    const expand = iconBtn('chat-media-popout chat-media-expand', `Inspect ${name}`, ICONS.expand, openViewer);
    actions.append(popout, expand);
    head.append(tableIco, title, meta, actions);

    const wrap = el('button', 'chat-table-peek');
    wrap.type = 'button';
    wrap.setAttribute('aria-label', `Inspect ${name}`);
    const table = el('table', 'chat-table-mini');
    const numericCol = parsed.header.map((_, idx) => parsed.body.length > 0 && parsed.body.every((r) => /^-?[\d.,]+%?$/.test((r[idx] ?? '').trim())));
    const thead = document.createElement('thead');
    const hr = document.createElement('tr');
    parsed.header.forEach((h, idx) => hr.append(el('th', numericCol[idx] ? 'is-num' : '', h)));
    if (parsed.clippedCols) hr.append(el('th', 'is-more', '…'));
    thead.append(hr);
    const tbody = document.createElement('tbody');
    for (const r of parsed.body) {
      const tr = document.createElement('tr');
      r.forEach((cell, idx) => tr.append(el('td', numericCol[idx] || /^-?[\d.,]+%?$/.test(cell.trim()) ? 'is-num' : '', cell)));
      if (parsed.clippedCols) tr.append(el('td', 'is-more', '…'));
      tbody.append(tr);
    }
    table.append(thead, tbody);
    wrap.append(table);
    if (parsed.clippedRows || reply.truncated) {
      const remaining = Math.max(0, parsed.totalRows - parsed.body.length);
      wrap.append(el('div', 'chat-table-more', remaining ? `+ ${remaining}${reply.truncated ? '+' : ''} more rows` : 'Open full table'));
    }
    wrap.addEventListener('click', (event) => { event.stopPropagation(); openViewer(); });
    card.replaceChildren(head, wrap);
    return true;
  }

  function renderDeferredCad(card, reply, hooks: InlineMediaHooks) {
    const { openFile, onExpand, onLoadCad } = hooks;
    const ext = String(reply.ext || card.dataset.ext || '').replace(/^\./, '');
    const format = window.cadParsers?.formatLabel ? window.cadParsers.formatLabel(ext) : (ext.toUpperCase() || '3D');
    const rawLabel = card.dataset.label || '';
    const name = (reply.name && (!rawLabel || rawLabel.toUpperCase() === format)) ? reply.name : (rawLabel || reply.name || 'Model');
    const filePath = reply.path || card.dataset.path;

    card._cadDispose?.();
    card._unloadCadToDeferred = null;

    const head = el('div', 'chat-media-head');
    const badge = el('span', 'cad-format-badge', format);
    const title = el('span', 'chat-media-name', name);
    title.title = name;
    const meta = el('span', 'chat-media-meta', formatBytes(reply.size));
    const actions = el('div', 'media-actions');
    const loadBtn = el('button', 'media-pill is-primary', 'Load 3D view');
    loadBtn.type = 'button';
    loadBtn.title = 'Load interactive 3D viewport on demand';
    let loading = false;
    loadBtn.addEventListener('click', async (event) => {
      event.stopPropagation();
      if (loading || !card.isConnected || !onLoadCad || !filePath) return;
      loading = true;
      loadBtn.disabled = true;
      loadBtn.textContent = 'Loading…';
      try {
        const full = await onLoadCad(filePath);
        if (!card.isConnected) return;
        if (full && !full.error && full.uri) {
          hydrateCard(card, { ...reply, ...full, deferredCad: false }, hooks);
          return;
        }
        loadBtn.textContent = 'Unavailable';
      } finally {
        loading = false;
        if (loadBtn.isConnected && loadBtn.textContent === 'Loading…') {
          loadBtn.disabled = false;
          loadBtn.textContent = 'Load 3D view';
        }
      }
    });
    actions.append(loadBtn);
    if (onExpand) {
      actions.append(iconBtn('chat-media-popout chat-media-expand', `Expand ${name}`, ICONS.expand, () => onExpand()));
    }
    actions.append(iconBtn('chat-media-popout', `Open ${name} in VS Code`, ICONS.popout, () => openFile?.(filePath)));
    head.append(badge, title, meta, actions);
    card.classList.add('is-cad-deferred');
    card.replaceChildren(head);
    return true;
  }

  function renderCad(card, reply, hooks: InlineMediaHooks) {
    const { openFile, onDownload, onExpand, onMarkupCad, onAttachCad, onAnswerCad, onBlenderRender, onOpenSlicer } = hooks;
    if (!window.cadViewer?.createViewport) return false;
    enforceCadCap(card);
    card.classList.remove('is-cad-deferred');
    const ext = card.dataset.ext || '';
    const format = window.cadParsers?.formatLabel ? window.cadParsers.formatLabel(ext) : ext.toUpperCase();
    const rawLabel = card.dataset.label || '';
    const name = (reply.name && (!rawLabel || rawLabel.toUpperCase() === format)) ? reply.name : (rawLabel || reply.name || 'Model');
    const filePath = reply.path || card.dataset.path;

    const head = el('div', 'chat-media-head');
    const badge = el('span', 'cad-format-badge', format);
    const title = el('span', 'chat-media-name', name);
    title.title = name;
    const meta = el('span', 'chat-media-meta', formatBytes(reply.size));
    const actions = el('div', 'media-actions');

    const viewport = window.cadViewer.createViewport({
      uri: reply.uri,
      name,
      filePath,
      formatOverride: reply.convertedFormat || ext,
      size: reply.size,
      compact: true,
      autoCenter: true,
      onMarkup: onMarkupCad ? (snap) => onMarkupCad({ path: filePath, name, snap }) : null,
      onAttachView: onAttachCad ? (snap) => onAttachCad({ path: filePath, name, snap }) : null,
      onAnswerSelection: onAnswerCad ? (cad) => onAnswerCad({ path: filePath, name, cad }) : null,
      onBlenderRender: onBlenderRender ? (opts) => onBlenderRender({ ...opts, path: filePath, name }) : null,
      onOpenSlicer: onOpenSlicer || null,
    });

    if (onDownload) {
      actions.append(iconBtn('chat-media-popout chat-media-download', `Download ${name}`, ICONS.download, () => onDownload({ path: filePath, name, uri: reply.uri })));
    }
    if (onMarkupCad && window.attachmentMarkup) {
      const markBtn = iconBtn('chat-media-popout chat-media-markup', `Capture & mark up ${name}`, ICONS.camera, async () => {
        const snap = await viewport.captureView();
        if (snap) onMarkupCad({ path: filePath, name, snap });
      });
      actions.append(markBtn);
    }
    const expand = iconBtn('chat-media-popout chat-media-expand', `Expand ${name}`, ICONS.expand, () => {
      if (onExpand) onExpand();
      else openFile(filePath);
    });
    const popout = iconBtn('chat-media-popout', `Open ${name} in VS Code`, ICONS.popout, () => openFile(filePath));
    actions.append(expand, popout);
    head.append(badge, title, meta, actions);

    card._cadDispose?.();
    card._cadViewport = viewport;
    activeCadCards.add(card);
    card._cadDispose = () => {
      activeCadCards.delete(card);
      if (card._cadViewport === viewport) card._cadViewport = null;
      viewport.dispose();
    };
    card._unloadCadToDeferred = () => {
      card._cadDispose?.();
      renderDeferredCad(card, { ...reply, deferredCad: true }, hooks);
    };
    card.replaceChildren(head, viewport.element);

    void viewport.ready.then((scene) => {
      if (!scene || !card.isConnected) return;
      const parts = [];
      if (scene.stats.triangles) parts.push(`${scene.stats.triangles.toLocaleString('en-US')} tris`);
      else if (scene.stats.entities || scene.stats.edges) parts.push(`${(scene.stats.entities || scene.stats.edges).toLocaleString('en-US')} entities`);
      if (scene.parts.length > 1) parts.push(`${scene.parts.length} ${scene.mode === '2d' ? 'layers' : 'parts'}`);
      if (reply.size) parts.push(formatBytes(reply.size));
      meta.textContent = parts.join(' · ');
    });
    return true;
  }

  function cleanupCardMedia(card) {
    if (!card) return;
    offscreenVideoObserver?.unobserve(card);
    activeVideoCards.delete(card);
    for (const el of card.querySelectorAll('video, audio')) {
      activePlayers.delete(el);
      try { el.pause(); el.removeAttribute('src'); el.load(); } catch {}
    }
    if (card._videoEl) card._videoEl = null;
  }

  function hydrateCard(card: any, reply: any, hooks: InlineMediaHooks = {}) {
    if (!card || !reply || reply.error) return false;
    cleanupCardMedia(card);
    const kind = reply.kind || card.dataset.mediaKind || kindForExt(card.dataset.ext);
    if (kind === 'audio' && reply.uri) renderAudio(card, reply, hooks);
    else if (kind === 'video' && (reply.uri || reply.deferredVideo)) renderVideo(card, reply, hooks);
    else if (kind === 'otio' && reply.otio) { if (renderOtio(card, reply, hooks) === false) return false; }
    else if ((kind === 'pdf' || kind === 'office') && reply.uri) renderDocument(card, reply, hooks);
    else if (kind === 'cad' && reply.deferredCad) { renderDeferredCad(card, reply, hooks); }
    else if (kind === 'cad' && reply.uri) {
      if (!window.cadViewer?.createViewport && window.clankerLazy?.ensureCadViewer) {
        void window.clankerLazy.ensureCadViewer().then(() => {
          if (card.isConnected) hydrateCard(card, reply, hooks);
        }).catch(() => {
          card.classList.remove('is-loading');
          card.removeAttribute('aria-busy');
        });
        return true;
      }
      if (renderCad(card, reply, hooks) === false) return false;
    }
    else if (kind === 'table') { if (renderTable(card, reply, hooks) === false) return false; }
    else return false;
    card._preview = reply;
    card.classList.remove('is-loading');
    card.removeAttribute('aria-busy');
    card.classList.add('is-ready');
    card.hidden = false;
    return true;
  }

  function disposeAll() {
    for (const card of [...activeVideoCards]) {
      activeVideoCards.delete(card);
      cleanupCardMedia(card);
    }
    for (const card of [...activeCadCards]) {
      activeCadCards.delete(card);
      try { card._cadDispose?.(); } catch {}
    }
  }

  const api = { kindForExt, formatTime, formatTimePrecise, formatBytes, computePeaks, parseTableSnippet, pauseOthers, buildCard, hydrateCard, disposeAll };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.inlineMedia = api;
})();
