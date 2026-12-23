type StageId = 'figma' | 'pcb' | 'cad' | 'code' | 'audio';
type AgentId = 'claude' | 'codex' | 'gemini';
type CmfPaletteKey = 'slate' | 'sand' | 'terra';
type PcbLayerKey = 'fcu' | 'bcu' | 'silk' | 'drc';
type CadTarget = 'rib' | 'grille';

interface StageConfig {
  readonly id: StageId;
  readonly num: number;
  readonly label: string;
  readonly tool: string;
  readonly agent: AgentId;
  readonly model: string;
  readonly file: string;
  readonly title: string;
  readonly handoff?: string;
  readonly user: string;
  readonly toolCmd: string;
  readonly toolMeta: string;
  readonly reply: string;
  readonly bud: string;
  readonly prompt: string;
  readonly actionLabel: string;
  readonly actionDone: string;
}

interface AlarmState {
  stage: StageId;
  cmf: CmfPaletteKey;
  figmaApplied: boolean;
  figmaMarkup: boolean;
  pcbLayers: Record<PcbLayerKey, boolean>;
  pcbFixed: boolean;
  pcbFocus: string;
  cadYaw: number;
  cadPitch: number;
  cadTarget: CadTarget;
  cadApplied: boolean;
  codeMarked: Set<number>;
  codeApplied: boolean;
  audioFile: string;
  audioTrimmed: boolean;
}

interface CmfPalette {
  readonly name: string;
  readonly body: string;
  readonly face: string;
  readonly digit: string;
  readonly brass: string;
}

interface ProjectedFace {
  readonly pts: ReadonlyArray<readonly [number, number, number]>;
  readonly z: number;
  readonly fill: string;
  readonly stroke: string;
}

declare global {
  interface Window {
    AGENT_ICONS?: Partial<Record<AgentId, string>>;
    webkitAudioContext?: typeof AudioContext;
  }
}

const STAGES: readonly StageConfig[] = [
  {
    id: 'figma',
    num: 1,
    label: '1. Industrial design',
    tool: 'Figma',
    agent: 'claude',
    model: 'Claude Opus 5.5',
    file: 'design/takt-01-cmf.fig',
    title: 'Figma Prototype & Markup',
    user: 'Sketch three calm bedside alarm clock studies in Figma: anodized housing, warm amber dot-matrix dial, brass snooze bar, and side rotary dimmer. Keep it under 120 mm wide.',
    toolCmd: 'figma.create_frames("takt-01-cmf.fig", variants=3)',
    toolMeta: '3 frames · 1.8s',
    reply: 'Created **Anodized Slate**, **Warm Sand**, and **Terracotta Dial** elevations at `118 × 62 × 46 mm`. Click **Show markup** to inspect the redline feedback sent back on the snooze bar and front chamfer.',
    bud: '<strong>Markup attached</strong> takt-01-cmf-edited.png · snooze bar + chamfer',
    prompt: 'Widen the brass snooze bar to 58 mm and soften the outer chamfer to 3 mm.',
    actionLabel: 'Apply redline',
    actionDone: 'Revert redline',
  },
  {
    id: 'pcb',
    num: 2,
    label: '2. Custom PCB',
    tool: 'KiCad',
    agent: 'codex',
    model: 'GPT-6.1-Sol',
    file: 'hw/takt01_main.kicad_pcb',
    title: 'KiCad 4-Layer Board Inspector',
    handoff: 'Condensed handoff from Claude Opus 5.5 (118 × 62 mm enclosure bounds)',
    user: 'Route a 4-layer KiCad board that fits the 118 × 62 mm shell with 2 mm mounting clearance: ESP32-C3, DS3231 RTC, MAX98357A I2S amp, USB-C PD, rotary encoder, and 28 mm speaker pads.',
    toolCmd: 'kicad.route_board("hw/takt01_main.kicad_pcb", layers=4)',
    toolMeta: '0 DRC · 4.2s',
    reply: 'Generated `hw/takt01_main.kicad_pcb` (`110 × 52 mm`, 4 layers). Toggle **Top Copper**, **Bottom Copper**, **Silkscreen**, and **DRC** in the board viewer to verify component clearances before fab.',
    bud: '<strong>Board verified</strong> 110 × 52 mm · 0 DRC errors · 7 key parts',
    prompt: 'Nudge J2 silkscreen clear of the bottom-right M2 mounting hole.',
    actionLabel: 'Fix silkscreen',
    actionDone: 'Reset silkscreen',
  },
  {
    id: 'cad',
    num: 3,
    label: '3. Enclosure design',
    tool: '3D CAD',
    agent: 'gemini',
    model: 'Gemini 4 Hydrogen',
    file: 'cad/takt01_shell.step',
    title: 'Inline 3D Enclosure Renderer',
    handoff: 'Condensed handoff from GPT-6.1-Sol (KiCad mounting holes & USB-C offset)',
    user: 'Build the two-piece CNC aluminum enclosure around hw/takt01_main.kicad_pcb with a top brass snooze bar pocket and rear speaker slots.',
    toolCmd: 'cad.export_step("cad/takt01_shell.step", shell="6061-T6")',
    toolMeta: '142 g · 3.1s',
    reply: 'Exported `cad/takt01_shell.step`. Drag inside the 3D renderer to orbit, or click the **Snooze rib** or **Speaker grille** directly to highlight faces and send exact coordinates back to CAD.',
    bud: '<strong>3D surface painted</strong> Rib_Snooze_02 · wall 1.6 mm',
    prompt: 'Thicken the highlighted snooze rib from 1.6 mm to 2.4 mm and open the rear baffle slots.',
    actionLabel: 'Thicken rib',
    actionDone: 'Show original 1.6 mm',
  },
  {
    id: 'code',
    num: 4,
    label: '4. Software engineering',
    tool: 'VS Code',
    agent: 'claude',
    model: 'Claude Sonnet 5.5',
    file: 'fw/src/alarm_ramp.c',
    title: 'Firmware Code Element & Line Marks',
    handoff: 'Condensed handoff from Gemini 4 Hydrogen (MAX98357A I2S pinout & rotary steps)',
    user: 'Write the wake-up volume ramp for the MAX98357A amplifier so Takt 01 wakes you gently instead of snapping to full volume.',
    toolCmd: 'edit fw/src/alarm_ramp.c (+34 -0)',
    toolMeta: 'compiled · 1.1s',
    reply: 'Wrote `fw/src/alarm_ramp.c`. Click any lines in the code viewer to mark them for modification, or apply the attached mark on **lines 13–18** to replace the linear ramp with a perceptual logarithmic curve.',
    bud: '<strong>Attached code</strong> fw/src/alarm_ramp.c · lines 13–18 marked',
    prompt: 'Swap lines 13–18 from linear volume steps to a perceptual log curve with a 15 s pre-chime.',
    actionLabel: 'Update marked lines',
    actionDone: 'Show original code',
  },
  {
    id: 'audio',
    num: 5,
    label: '5. Audio design',
    tool: 'Audio / WAV',
    agent: 'codex',
    model: 'GPT-6.1-Sol',
    file: 'audio/dawn-marimba.wav',
    title: 'Playable Alarm Ringtones & Tail Trim',
    handoff: 'Condensed handoff from Claude Sonnet 5.5 (16-bit 48 kHz mono I2S buffer)',
    user: 'Generate three calm acoustic alarm ringtones as .wav files so I can pick one and fit it inside the 2.5 s flash loop.',
    toolCmd: 'audio.render_wavs(["dawn-marimba.wav", "brass-bell-soft.wav", "woodblock-pulse.wav"])',
    toolMeta: '3 files · 2.4s',
    reply: 'Synthesized three `.wav` chimes. Click **Play** to audition them in chat. `dawn-marimba.wav` carries an unnecessary **1.8 s decay tail** (highlighted on the waveform) that Clanker can trim cleanly.',
    bud: '<strong>Selected region</strong> dawn-marimba.wav · trim 2.40s to 4.20s',
    prompt: 'Trim the unnecessary decay tail after 2.40 s with a 60 ms cosine fade-out.',
    actionLabel: 'Trim tail',
    actionDone: 'Restore untrimmed',
  },
];

const state: AlarmState = {
  stage: 'figma',
  cmf: 'slate',
  figmaApplied: false,
  figmaMarkup: true,
  pcbLayers: { fcu: true, bcu: true, silk: true, drc: true },
  pcbFixed: false,
  pcbFocus: 'U1 · ESP32-C3',
  cadYaw: -0.58,
  cadPitch: 0.42,
  cadTarget: 'rib',
  cadApplied: false,
  codeMarked: new Set([13, 14, 15, 16, 17, 18]),
  codeApplied: false,
  audioFile: 'dawn-marimba.wav',
  audioTrimmed: false,
};

const byId = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing alarm-clock element #${id}`);
  return el as T;
};

const isStageId = (value: string | null | undefined): value is StageId =>
  STAGES.some((s) => s.id === value);

const params = new URLSearchParams(location.search);
if (params.get('theme') === 'light') document.documentElement.classList.add('theme-light');
const initialStage = params.get('stage');
if (isStageId(initialStage)) state.stage = initialStage;

window.addEventListener('message', (e: MessageEvent<{ deckTheme?: string; walkthroughStage?: string }>) => {
  if (e.origin !== location.origin) return;
  if (e.data?.deckTheme === 'light' || e.data?.deckTheme === 'dark') {
    document.documentElement.classList.toggle('theme-light', e.data.deckTheme === 'light');
    renderWorkspace();
  }
  if (isStageId(e.data?.walkthroughStage)) {
    selectStage(e.data.walkthroughStage, false);
  }
});

function fmtProse(text: string): string {
  return text
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
}

function currentApplied(id: StageId): boolean {
  if (id === 'figma') return state.figmaApplied;
  if (id === 'pcb') return state.pcbFixed;
  if (id === 'cad') return state.cadApplied;
  if (id === 'code') return state.codeApplied;
  return state.audioTrimmed;
}

function toggleCurrentApplied(): void {
  if (state.stage === 'figma') state.figmaApplied = !state.figmaApplied;
  else if (state.stage === 'pcb') state.pcbFixed = !state.pcbFixed;
  else if (state.stage === 'cad') state.cadApplied = !state.cadApplied;
  else if (state.stage === 'code') state.codeApplied = !state.codeApplied;
  else state.audioTrimmed = !state.audioTrimmed;
  renderAll();
  if (currentApplied(state.stage)) {
    const thread = byId('thread');
    thread.scrollTop = thread.scrollHeight;
  }
}

function selectStage(id: StageId, notifyParent = true): void {
  state.stage = id;
  renderAll();
  if (notifyParent && window.parent !== window) {
    window.parent.postMessage({ walkthroughStage: id }, location.origin);
  }
}

function renderTabs(): void {
  byId('stageTabs').replaceChildren(
    ...STAGES.map((s) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tool-tab';
      btn.setAttribute('role', 'tab');
      btn.dataset.agent = s.agent;
      btn.dataset.stage = s.id;
      btn.setAttribute('aria-selected', String(s.id === state.stage));
      btn.innerHTML = `<i></i>${s.tool}`;
      btn.addEventListener('click', () => selectStage(s.id));
      return btn;
    }),
  );
}

function currentStage(): StageConfig {
  return STAGES.find((x) => x.id === state.stage) ?? STAGES[0];
}

function renderThread(): void {
  const s = currentStage();
  const applied = currentApplied(s.id);
  const icon = window.AGENT_ICONS?.[s.agent] ?? '';
  const followReplies: Record<StageId, string> = {
    figma: 'Updated `takt-01-cmf.fig`: brass snooze bar widened from `42 mm` to `58 mm`, outer bezel chamfer softened from `1.5 mm` to `3.0 mm`.',
    pcb: 'Shifted `J2` silkscreen 1.4 mm inward away from mounting hole `H4`. Re-ran KiCad DRC: **0 errors, 0 warnings**.',
    cad: 'Reinforced `Rib_Snooze_02` from `1.6 mm` to `2.4 mm` (+3.4 g) and widened rear speaker slots by 15%. Re-exported `cad/takt01_shell.step`.',
    code: 'Replaced linear PWM steps on lines 13–18 with `perceptual_gain_q15()` plus a 15-second gentle pre-chime. Build passed (`arm-none-eabi-gcc`).',
    audio: 'Trimmed `dawn-marimba.wav` at `2.40 s` with a 60 ms cosine fade-out (`4.20 s → 2.40 s`, 115 KB saved, seamless loop verified).',
  };
  const followReply = followReplies[s.id];

  const lines = [...state.codeMarked].sort((a, b) => a - b);
  const budHtml =
    s.id === 'code'
      ? `<strong>Attached code</strong> fw/src/alarm_ramp.c · ${lines.length ? `lines ${lines[0]}–${lines.at(-1)} marked` : 'click lines to mark'}`
      : s.id === 'cad'
        ? `<strong>3D face selected</strong> ${state.cadTarget === 'rib' ? `Rib_Snooze_02 · ${state.cadApplied ? '2.4 mm wall (reinforced)' : '1.6 mm wall'}` : `Speaker_Baffle_04 · ${state.cadApplied ? '18% open area' : '12% open area'}`}`
        : s.id === 'audio'
          ? `<strong>Selected clip</strong> ${state.audioFile} · ${state.audioTrimmed ? 'trimmed 2.40 s' : 'tail 2.40s–4.20s'}`
          : s.bud;

  byId('thread').innerHTML = `
    ${s.handoff ? `<div class="handoff">${s.handoff}</div>` : ''}
    <div class="bubble">${s.user}</div>
    <div class="reply">
      <div class="role" data-agent="${s.agent}">${icon}<span>${s.model}</span><span class="role-meta">${s.tool} MCP</span></div>
      <div class="tool-line"><b>${s.tool}</b><span>${s.toolCmd}</span><em>${s.toolMeta}</em></div>
      <p class="prose">${fmtProse(s.reply)}</p>
    </div>
    ${applied ? `
      <div class="bubble">${s.prompt}<div class="bubble-attach">${s.file}</div></div>
      <div class="reply">
        <div class="role" data-agent="${s.agent}">${icon}<span>${s.model}</span><span class="role-meta">Updated</span></div>
        <p class="prose">${fmtProse(followReply)}</p>
      </div>
    ` : ''}
  `;
  byId('composerBud').innerHTML = budHtml;
  byId('composerPrompt').textContent = s.prompt;
  byId('stageAction').textContent = applied ? s.actionDone : s.actionLabel;
}

function renderFigma(controls: HTMLElement, stageEl: HTMLElement, statusEl: HTMLElement): void {
  const palettes: Record<CmfPaletteKey, CmfPalette> = {
    slate: { name: 'Anodized Slate', body: '#2a2e38', face: '#14161c', digit: '#f5a65b', brass: '#d6a85c' },
    sand: { name: 'Warm Sand', body: '#c8bfb0', face: '#1c1b19', digit: '#ffb067', brass: '#b78942' },
    terra: { name: 'Terracotta Dial', body: '#8f4331', face: '#1a1514', digit: '#ffd29d', brass: '#d9b36c' },
  };
  const pal = palettes[state.cmf];
  const seg = document.createElement('div');
  seg.className = 'seg';
  for (const key of Object.keys(palettes) as CmfPaletteKey[]) {
    const item = palettes[key];
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = item.name;
    b.setAttribute('aria-pressed', String(state.cmf === key));
    b.addEventListener('click', () => {
      state.cmf = key;
      renderWorkspace();
    });
    seg.append(b);
  }
  const markBtn = document.createElement('button');
  markBtn.type = 'button';
  markBtn.className = 'btn';
  markBtn.textContent = state.figmaMarkup ? 'Hide markup' : 'Show markup';
  markBtn.setAttribute('aria-pressed', String(state.figmaMarkup));
  markBtn.addEventListener('click', () => {
    state.figmaMarkup = !state.figmaMarkup;
    renderWorkspace();
  });
  controls.append(seg, markBtn);

  const barW = state.figmaApplied ? 156 : 112;
  const barX = 270 - barW / 2;
  const rx = state.figmaApplied ? 26 : 14;
  stageEl.innerHTML = `
    <div class="canvas-box">
      <svg viewBox="0 0 640 310" role="img" aria-label="Takt 01 Figma industrial design prototype">
        <defs>
          <pattern id="fgGrid" width="24" height="24" patternUnits="userSpaceOnUse">
            <path d="M24 0H0V24" fill="none" stroke="currentColor" stroke-opacity="0.06" stroke-width="1"/>
          </pattern>
        </defs>
        <rect width="640" height="310" fill="url(#fgGrid)"/>
        <rect x="${barX}" y="68" width="${barW}" height="15" rx="6" fill="${pal.brass}"/>
        <rect x="115" y="80" width="310" height="162" rx="${rx}" fill="${pal.body}" stroke="rgba(255,255,255,0.16)" stroke-width="1.5"/>
        <rect x="136" y="102" width="268" height="118" rx="${Math.max(8, rx - 10)}" fill="${pal.face}"/>
        <text x="270" y="176" text-anchor="middle" fill="${pal.digit}" font-family="JetBrains Mono, monospace" font-size="56" font-weight="600" letter-spacing="4">06:30</text>
        <text x="156" y="206" fill="${pal.digit}" fill-opacity="0.65" font-family="Inter, sans-serif" font-size="11" font-weight="500">ALARM ON · 68%</text>
        <rect x="425" y="128" width="16" height="58" rx="5" fill="${pal.brass}"/>
        <line x1="433" y1="134" x2="433" y2="180" stroke="#181614" stroke-opacity="0.35" stroke-width="2" stroke-dasharray="3 3"/>
        <rect x="492" y="80" width="94" height="162" rx="${rx}" fill="${pal.body}" stroke="rgba(255,255,255,0.16)" stroke-width="1.5"/>
        <rect x="520" y="68" width="38" height="14" rx="5" fill="${pal.brass}"/>
        <circle cx="539" cy="158" r="24" fill="none" stroke="${pal.brass}" stroke-width="3"/>
        <circle cx="539" cy="158" r="14" fill="${pal.face}"/>
        <text x="270" y="276" text-anchor="middle" fill="currentColor" fill-opacity="0.55" font-family="JetBrains Mono, monospace" font-size="11">FRONT · 118 × 62 mm (R${state.figmaApplied ? '3.0' : '1.5'})</text>
        <text x="539" y="276" text-anchor="middle" fill="currentColor" fill-opacity="0.55" font-family="JetBrains Mono, monospace" font-size="11">SIDE · 46 mm</text>
        ${state.figmaMarkup && !state.figmaApplied ? `
          <ellipse cx="270" cy="74" rx="74" ry="18" fill="none" stroke="#ff5c4d" stroke-width="2.5" stroke-dasharray="6 4"/>
          <path d="M342 66 L418 42" stroke="#ff5c4d" stroke-width="2" fill="none"/>
          <text x="424" y="45" fill="#ff5c4d" font-family="Inter, sans-serif" font-size="12" font-weight="600">widen bar to 58 mm</text>
          <circle cx="122" cy="92" r="18" fill="none" stroke="#ff5c4d" stroke-width="2.5"/>
          <text x="24" y="54" fill="#ff5c4d" font-family="Inter, sans-serif" font-size="12" font-weight="600">R3 chamfer</text>
          <path d="M88 58 L110 79" stroke="#ff5c4d" stroke-width="2" fill="none"/>
        ` : ''}
      </svg>
      <span class="canvas-hint">${state.figmaApplied ? 'Updated Figma frame · R3.0 chamfer, 58 mm snooze bar' : 'Figma live preview · redline markup attached'}</span>
    </div>
    <div class="metrics">
      <div class="metric"><span>Footprint</span><b>118 × 62 × 46 mm</b></div>
      <div class="metric"><span>Snooze bar</span><b>${state.figmaApplied ? '58 mm brass' : '42 mm brass'}</b></div>
      <div class="metric"><span>Outer chamfer</span><b>${state.figmaApplied ? 'R3.0 mm' : 'R1.5 mm'}</b></div>
    </div>
  `;
  statusEl.textContent = `CMF: ${pal.name} · synced with Figma`;
}

function renderPcb(controls: HTMLElement, stageEl: HTMLElement, statusEl: HTMLElement): void {
  const layers: ReadonlyArray<readonly [PcbLayerKey, string]> = [
    ['fcu', 'F.Cu'],
    ['bcu', 'B.Cu'],
    ['silk', 'Silk'],
    ['drc', 'DRC'],
  ];
  for (const [key, label] of layers) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn';
    b.textContent = label;
    b.setAttribute('aria-pressed', String(state.pcbLayers[key]));
    b.addEventListener('click', () => {
      state.pcbLayers[key] = !state.pcbLayers[key];
      renderWorkspace();
    });
    controls.append(b);
  }

  const parts = [
    { id: 'U1 · ESP32-C3', x: 130, y: 115, w: 96, h: 74, label: 'U1 ESP32-C3' },
    { id: 'U2 · MAX98357A I2S Amp', x: 270, y: 105, w: 72, h: 52, label: 'U2 AMP' },
    { id: 'U3 · DS3231 RTC', x: 270, y: 178, w: 72, h: 42, label: 'U3 RTC' },
    { id: 'J1 · USB-C PD', x: 74, y: 140, w: 34, h: 48, label: 'USB-C' },
    { id: 'SW1 · Snooze Bar', x: 245, y: 58, w: 120, h: 24, label: 'SW1 SNOOZE' },
    { id: 'ENC1 · Rotary Dimmer', x: 504, y: 128, w: 46, h: 64, label: 'ENC1' },
    { id: 'SPK1 · 28 mm Driver', x: 392, y: 116, w: 74, h: 74, label: 'SPK1' },
  ];
  const j2Y = state.pcbFixed ? 222 : 244;

  stageEl.innerHTML = `
    <div class="canvas-box">
      <svg viewBox="0 0 640 310" id="pcbSvg" role="img" aria-label="Takt 01 KiCad PCB layout">
        <rect x="64" y="42" width="512" height="226" rx="18" fill="#10251c" stroke="#3fcf8e" stroke-width="2"/>
        ${([[86, 64], [554, 64], [86, 246], [554, 246]] as const).map(([cx, cy]) => `
          <circle cx="${cx}" cy="${cy}" r="10" fill="#0b0c0f" stroke="#d4a359" stroke-width="3"/>
        `).join('')}
        ${state.pcbLayers.bcu ? `
          <g stroke="#3ea8ec" stroke-width="2.2" fill="none" stroke-opacity="0.72">
            <path d="M108 164 H130 M226 150 H270 M342 132 H392 M342 198 H465 V160 H504"/>
            <path d="M178 189 V230 H306 V220"/>
          </g>
        ` : ''}
        ${state.pcbLayers.fcu ? `
          <g stroke="#e05a47" stroke-width="2.4" fill="none" stroke-opacity="0.9">
            <path d="M108 152 H130 M226 132 H270 M226 164 H252 V198 H270 M306 82 V105 M342 146 H392"/>
            <path d="M178 115 V70 H245 M365 70 H526 V128"/>
          </g>
        ` : ''}
        ${parts.map((p) => `
          <g data-part="${p.id}" style="cursor:pointer">
            <rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" rx="6" fill="#171b22" stroke="${state.pcbFocus === p.id ? '#ffa66b' : '#8f9aa8'}" stroke-width="${state.pcbFocus === p.id ? 2.4 : 1.2}"/>
            ${state.pcbLayers.silk ? `<text x="${p.x + p.w / 2}" y="${p.y + p.h / 2 + 4}" text-anchor="middle" fill="#ecebe7" font-family="JetBrains Mono, monospace" font-size="10.5">${p.label}</text>` : ''}
          </g>
        `).join('')}
        ${state.pcbLayers.silk ? `<text x="536" y="${j2Y}" text-anchor="middle" fill="${state.pcbFixed ? '#3fcf8e' : '#ff7a60'}" font-family="JetBrains Mono, monospace" font-size="10.5" font-weight="600">J2</text>` : ''}
        ${state.pcbLayers.drc && !state.pcbFixed ? `<circle cx="546" cy="244" r="16" fill="none" stroke="#ff7a60" stroke-width="2" stroke-dasharray="4 3"/>` : ''}
      </svg>
      <span class="canvas-hint">Selected: ${state.pcbFocus} · ${state.pcbFixed ? '0 DRC warnings' : '1 silkscreen overlap on J2'}</span>
    </div>
    <div class="metrics">
      <div class="metric"><span>Board size</span><b>110 × 52 mm · 4L</b></div>
      <div class="metric"><span>DRC status</span><b>${state.pcbFixed ? '0 errors · 0 warnings' : '0 errors · 1 silk'}</b></div>
      <div class="metric"><span>Inspecting</span><b>${state.pcbFocus}</b></div>
    </div>
  `;
  stageEl.querySelectorAll<SVGGElement>('[data-part]').forEach((g) => {
    g.addEventListener('click', () => {
      if (g.dataset.part) {
        state.pcbFocus = g.dataset.part;
        renderWorkspace();
      }
    });
  });
  statusEl.textContent = 'KiCad 8 board rendered inline inside Clanker Controller';
}

function renderCad(controls: HTMLElement, stageEl: HTMLElement, statusEl: HTMLElement): void {
  const seg = document.createElement('div');
  seg.className = 'seg';
  const targets: ReadonlyArray<readonly [CadTarget, string]> = [
    ['rib', 'Highlight snooze rib'],
    ['grille', 'Highlight speaker baffle'],
  ];
  for (const [id, label] of targets) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.setAttribute('aria-pressed', String(state.cadTarget === id));
    b.addEventListener('click', () => {
      state.cadTarget = id;
      renderAll();
    });
    seg.append(b);
  }
  const reset = document.createElement('button');
  reset.type = 'button';
  reset.className = 'btn';
  reset.textContent = 'Reset view';
  controls.append(seg, reset);

  stageEl.innerHTML = `
    <div class="canvas-box">
      <canvas id="cadCanvas" width="640" height="310" aria-label="Interactive 3D enclosure model of Takt 01"></canvas>
      <span class="canvas-hint">Drag to orbit 3D STEP · ${state.cadApplied ? 'Snooze rib 2.4 mm reinforced' : 'Snooze rib 1.6 mm highlighted'}</span>
    </div>
    <div class="metrics">
      <div class="metric"><span>Selected face</span><b>${state.cadTarget === 'rib' ? 'Rib_Snooze_02' : 'Speaker_Baffle_04'}</b></div>
      <div class="metric"><span>Wall thickness</span><b>${state.cadApplied ? '2.4 mm (updated)' : '1.6 mm'}</b></div>
      <div class="metric"><span>Material</span><b>6061-T6 · ${state.cadApplied ? '145.4 g' : '142.0 g'}</b></div>
    </div>
  `;
  const canvas = byId<HTMLCanvasElement>('cadCanvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const drawCad = (): void => {
    const light = document.documentElement.classList.contains('theme-light');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const cy = Math.cos(state.cadYaw);
    const sy = Math.sin(state.cadYaw);
    const cp = Math.cos(state.cadPitch);
    const sp = Math.sin(state.cadPitch);
    const proj = ([x, y, z]: readonly [number, number, number]): readonly [number, number, number] => {
      const rx = x * cy - z * sy;
      const rz = x * sy + z * cy;
      const ry = y * cp - rz * sp;
      const rz2 = y * sp + rz * cp;
      const s = 540 / (540 + rz2);
      return [320 + rx * s, 162 + ry * s, rz2];
    };
    const allFaces: ProjectedFace[] = [];
    const addBox = (cx: number, cy0: number, cz: number, wx: number, wy: number, wz: number, fill: string, stroke: string): void => {
      const hx = wx / 2;
      const hy = wy / 2;
      const hz = wz / 2;
      const corners: ReadonlyArray<readonly [number, number, number]> = [
        [-hx, -hy, -hz], [hx, -hy, -hz], [hx, hy, -hz], [-hx, hy, -hz],
        [-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz],
      ];
      const pts = corners.map(([x, y, z]) => proj([cx + x, cy0 + y, cz + z]));
      const faceIndices: ReadonlyArray<readonly [number, number, number, number]> = [
        [0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [2, 3, 7, 6], [1, 2, 6, 5], [0, 3, 7, 4],
      ];
      for (const idx of faceIndices) {
        allFaces.push({
          pts: idx.map((i) => pts[i]),
          z: idx.reduce((sum, i) => sum + pts[i][2], 0) / 4,
          fill,
          stroke,
        });
      }
    };
    addBox(0, 8, 0, 224, 118, 86, light ? 'rgba(195,190,180,0.92)' : 'rgba(42,46,56,0.94)', light ? 'rgba(22,22,26,0.28)' : 'rgba(255,255,255,0.2)');
    addBox(0, 8, -45, 190, 82, 4, '#14161c', 'rgba(255,166,107,0.55)');
    const ribColor = state.cadTarget === 'rib' ? (state.cadApplied ? 'rgba(63,207,142,0.88)' : 'rgba(255,107,91,0.88)') : 'rgba(214,168,92,0.92)';
    addBox(0, -56, 0, 112, state.cadApplied ? 14 : 10, 26, ribColor, '#ffffff');
    addBox(118, 6, 0, 12, 46, 36, 'rgba(214,168,92,0.92)', 'rgba(0,0,0,0.3)');
    const grilleColor = state.cadTarget === 'grille' ? (state.cadApplied ? 'rgba(63,207,142,0.86)' : 'rgba(255,107,91,0.88)') : 'rgba(62,168,236,0.6)';
    addBox(0, 10, 45, state.cadApplied ? 132 : 108, 48, 3, grilleColor, 'rgba(255,255,255,0.32)');
    allFaces.sort((a, b) => b.z - a.z);
    for (const f of allFaces) {
      ctx.beginPath();
      f.pts.forEach((p, n) => {
        if (n) ctx.lineTo(p[0], p[1]);
        else ctx.moveTo(p[0], p[1]);
      });
      ctx.closePath();
      ctx.fillStyle = f.fill;
      ctx.fill();
      ctx.strokeStyle = f.stroke;
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }
  };

  reset.addEventListener('click', () => {
    state.cadYaw = -0.58;
    state.cadPitch = 0.42;
    drawCad();
  });
  drawCad();
  let dragging = false;
  let lx = 0;
  let ly = 0;
  canvas.addEventListener('pointerdown', (e: PointerEvent) => {
    dragging = true;
    lx = e.clientX;
    ly = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e: PointerEvent) => {
    if (!dragging) return;
    state.cadYaw += (e.clientX - lx) * 0.01;
    state.cadPitch = Math.max(-1.1, Math.min(1.1, state.cadPitch + (e.clientY - ly) * 0.01));
    lx = e.clientX;
    ly = e.clientY;
    drawCad();
  });
  canvas.addEventListener('pointerup', () => {
    dragging = false;
  });
  statusEl.textContent = 'Interactive 3D STEP viewer (0 tokens spent while orbiting)';
}

function renderCode(controls: HTMLElement, stageEl: HTMLElement, statusEl: HTMLElement): void {
  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'btn';
  clearBtn.textContent = 'Mark lines 13–18';
  clearBtn.addEventListener('click', () => {
    state.codeMarked = new Set([13, 14, 15, 16, 17, 18]);
    renderAll();
  });
  controls.append(clearBtn);

  type CodeLine = readonly [num: number, sign: ' ' | '+' | '-', text: string];
  const original: readonly CodeLine[] = [
    [10, ' ', 'void alarm_ramp_tick(alarm_state_t *s) {'],
    [11, ' ', '  if (!s->active) return;'],
    [12, ' ', '  s->elapsed_ms += 100;'],
    [13, ' ', '  float pct = (float)s->elapsed_ms / 15000.0f;'],
    [14, ' ', '  if (pct > 1.0f) pct = 1.0f;'],
    [15, ' ', '  // Linear gain jumps too loud in the first two seconds'],
    [16, ' ', '  uint16_t gain = (uint16_t)(pct * GAIN_MAX);'],
    [17, ' ', '  i2s_set_gain(gain);'],
    [18, ' ', '  s->phase = ALARM_MAIN;'],
    [19, ' ', '}'],
  ];
  const updated: readonly CodeLine[] = [
    [10, ' ', 'void alarm_ramp_tick(alarm_state_t *s) {'],
    [11, ' ', '  if (!s->active) return;'],
    [12, ' ', '  s->elapsed_ms += 100;'],
    [13, '-', '  float pct = (float)s->elapsed_ms / 15000.0f;'],
    [14, '-', '  uint16_t gain = (uint16_t)(pct * GAIN_MAX);'],
    [13, '+', '  bool pre = s->elapsed_ms < 15000;'],
    [14, '+', '  float pct = fminf(1.0f, (float)s->elapsed_ms / 30000.0f);'],
    [15, '+', '  uint16_t gain = perceptual_gain_q15(pre ? pct * 0.35f : pct);'],
    [16, '+', '  i2s_set_gain(gain);'],
    [17, '+', '  s->phase = pre ? ALARM_PRE_CHIME : ALARM_MAIN;'],
    [18, ' ', '}'],
  ];

  const view = document.createElement('div');
  view.className = 'code-view';
  const rows = state.codeApplied ? updated : original;
  for (const [num, sign, text] of rows) {
    const row = document.createElement('div');
    row.className =
      'code-line' +
      (sign === '+' ? ' is-add' : sign === '-' ? ' is-del' : !state.codeApplied && state.codeMarked.has(num) ? ' is-marked' : '');
    row.innerHTML = `<span class="code-num">${num}</span><span class="code-sign">${sign}</span><span class="code-text"></span>`;
    const codeText = row.querySelector<HTMLElement>('.code-text');
    if (codeText) codeText.textContent = text;
    if (!state.codeApplied) {
      row.addEventListener('click', () => {
        if (state.codeMarked.has(num)) state.codeMarked.delete(num);
        else state.codeMarked.add(num);
        renderAll();
      });
    }
    view.append(row);
  }
  stageEl.append(view);
  statusEl.textContent = state.codeApplied
    ? 'Updated only the marked lines in fw/src/alarm_ramp.c'
    : 'Click any lines to mark them in the attached code element';
}

let audioCtx: AudioContext | null = null;
function playChime(file: string, trimmed: boolean): void {
  const Ctx = window.AudioContext ?? window.webkitAudioContext;
  if (!Ctx) return;
  audioCtx ??= new Ctx();
  const ctx = audioCtx;
  const now = ctx.currentTime;
  const notes =
    file === 'dawn-marimba.wav'
      ? [523.25, 659.25, 783.99, 1046.5]
      : file === 'brass-bell-soft.wav'
        ? [440, 659.25, 880]
        : [392, 392, 523.25, 392];
  const decay = file === 'dawn-marimba.wav' && !trimmed ? 1.8 : 0.45;
  notes.forEach((freq, i) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = file === 'woodblock-pulse.wav' ? 'triangle' : 'sine';
    osc.frequency.setValueAtTime(freq, now + i * 0.28);
    gain.gain.setValueAtTime(0.001, now + i * 0.28);
    gain.gain.exponentialRampToValueAtTime(0.12, now + i * 0.28 + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0008, now + i * 0.28 + decay);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now + i * 0.28);
    osc.stop(now + i * 0.28 + decay + 0.04);
  });
}

function renderAudio(controls: HTMLElement, stageEl: HTMLElement, statusEl: HTMLElement): void {
  const playBtn = document.createElement('button');
  playBtn.type = 'button';
  playBtn.className = 'btn';
  playBtn.textContent = 'Play selected';
  playBtn.addEventListener('click', () => playChime(state.audioFile, state.audioTrimmed));
  controls.append(playBtn);

  const clips = [
    { name: 'dawn-marimba.wav', desc: 'Warm wooden marimba arpeggio · C5–E5–G5–C6', dur: state.audioTrimmed ? '2.40 s (trimmed)' : '4.20 s (1.80 s tail)' },
    { name: 'brass-bell-soft.wav', desc: 'Soft struck brass harmonic chime · A4–E5–A5', dur: '2.20 s' },
    { name: 'woodblock-pulse.wav', desc: 'Rhythmic acoustic woodblock pulse · 96 BPM', dur: '1.95 s' },
  ];

  stageEl.innerHTML = `
    <div class="canvas-box" style="min-height:170px">
      <canvas id="waveCanvas" width="640" height="170" aria-label="Waveform of selected alarm ringtone"></canvas>
      <span class="canvas-hint">${state.audioFile} · ${state.audioFile === 'dawn-marimba.wav' && state.audioTrimmed ? '2.40 s clean loop' : state.audioFile === 'dawn-marimba.wav' ? 'Unnecessary tail highlighted (2.40s–4.20s)' : 'Ready to audition'}</span>
    </div>
    <div class="audio-list" id="audioList"></div>
  `;
  const list = byId('audioList');
  for (const clip of clips) {
    const row = document.createElement('div');
    row.className = 'audio-row' + (state.audioFile === clip.name ? ' is-active' : '');
    row.innerHTML = `<button class="btn" type="button">Play</button><div class="audio-info"><b>${clip.name}</b><span>${clip.desc}</span></div><span class="audio-dur">${clip.dur}</span>`;
    row.addEventListener('click', (e: MouseEvent) => {
      state.audioFile = clip.name;
      if (e.target instanceof HTMLElement && e.target.tagName === 'BUTTON') {
        playChime(clip.name, state.audioTrimmed);
      }
      renderAll();
    });
    list.append(row);
  }

  const canvas = byId<HTMLCanvasElement>('waveCanvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const light = document.documentElement.classList.contains('theme-light');
  const bars = 84;
  const showTail = state.audioFile === 'dawn-marimba.wav' && !state.audioTrimmed;
  const cutX = Math.floor(bars * (2.4 / 4.2));
  if (showTail) {
    ctx.fillStyle = 'rgba(255, 107, 91, 0.14)';
    ctx.fillRect((cutX / bars) * 640, 0, 640 - (cutX / bars) * 640, 170);
  }
  for (let i = 0; i < bars; i++) {
    const t = i / bars;
    const amp =
      state.audioFile === 'dawn-marimba.wav'
        ? showTail
          ? i < cutX
            ? Math.abs(Math.sin(t * 28)) * (1 - t * 0.65) + 0.14
            : Math.max(0.03, (1 - t) * 0.14)
          : Math.abs(Math.sin(t * 18)) * (1 - t * 0.45) + 0.14
        : state.audioFile === 'brass-bell-soft.wav'
          ? Math.abs(Math.sin(t * 14)) * (1 - t * 0.7) + 0.1
          : i % 6 < 2
            ? 0.72
            : 0.12;
    const h = Math.max(6, amp * 110);
    ctx.fillStyle = showTail && i >= cutX ? '#ff7a60' : light ? '#6254e8' : '#8f84ff';
    ctx.fillRect(10 + i * 7.4, 85 - h / 2, 4.5, h);
  }
  if (showTail) {
    ctx.strokeStyle = '#ff7a60';
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo((cutX / bars) * 640, 0);
    ctx.lineTo((cutX / bars) * 640, 170);
    ctx.stroke();
  }
  statusEl.textContent = state.audioTrimmed
    ? 'Trimmed dawn-marimba.wav to 2.40 s (48 kHz 16-bit mono)'
    : 'Select a .wav file and trim the trailing decay right inside chat';
}

function renderWorkspace(): void {
  const s = currentStage();
  byId('wsTitle').textContent = s.title;
  byId('wsFile').textContent = s.file;
  const controls = byId('wsControls');
  const stageEl = byId('wsStage');
  const statusEl = byId('wsStatus');
  controls.replaceChildren();
  stageEl.replaceChildren();
  if (s.id === 'figma') renderFigma(controls, stageEl, statusEl);
  else if (s.id === 'pcb') renderPcb(controls, stageEl, statusEl);
  else if (s.id === 'cad') renderCad(controls, stageEl, statusEl);
  else if (s.id === 'code') renderCode(controls, stageEl, statusEl);
  else renderAudio(controls, stageEl, statusEl);
}

function renderAll(): void {
  renderTabs();
  renderThread();
  renderWorkspace();
}

byId('stageAction').addEventListener('click', toggleCurrentApplied);
byId('prevStage').addEventListener('click', () => {
  const i = STAGES.findIndex((s) => s.id === state.stage);
  selectStage(STAGES[(i - 1 + STAGES.length) % STAGES.length].id);
});
byId('nextStage').addEventListener('click', () => {
  const i = STAGES.findIndex((s) => s.id === state.stage);
  selectStage(STAGES[(i + 1) % STAGES.length].id);
});

renderAll();
export {};
