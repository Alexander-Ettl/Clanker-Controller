type ClipKind = 'midi' | 'vocal' | 'bass';

const params = new URLSearchParams(location.search);
const host = params.get('host') || 'onshape';
const BEFORE = params.get('layer') === 'before'; // the host as it is, without anything Clanker adds
const stage = document.getElementById('stage') as HTMLElement;

const px = (n: number): string => `${n}px`;
const box = (x: number, y: number, w: number, h: number): Partial<CSSStyleDeclaration> => ({
  left: px(x),
  top: px(y),
  width: px(w),
  height: px(h),
});

const el = (cls: string, style: Partial<CSSStyleDeclaration> = {}, html = ''): HTMLDivElement => {
  const d = document.createElement('div');
  d.className = cls;
  Object.assign(d.style, style);
  d.innerHTML = html;
  stage.append(d);
  return d;
};

const LOGO = '/img/projects/clanker.svg';
const SEND = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M8 13V3M3.5 7.5 8 3l4.5 4.5"/></svg>';
const PART = '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.2"><path d="M3 6.5 9 3l6 3.5v6L9 16l-6-3.5z"/><path d="M3 6.5 9 10l6-3.5M9 10v6"/></svg>';

function background(src: string, w: number, h: number): Promise<void> {
  stage.style.width = px(w);
  stage.style.height = px(h);
  const img = new Image();
  img.className = 'bg';
  img.src = src;
  img.width = w;
  img.height = h;
  stage.append(img);
  return new Promise((resolve) => {
    img.onload = () => resolve();
  });
}

async function onshape(): Promise<void> {
  await background('src/onshape-part-studio.png', 1930, 937);
  stage.classList.add('os');
  if (BEFORE) return;
  // Opening a right panel moves the view cube to the left of it, as Onshape does.
  const cube = document.createElement('canvas');
  cube.width = 200;
  cube.height = 205;
  const bg = stage.querySelector<HTMLImageElement>('img.bg');
  const cx = cube.getContext('2d');
  if (bg && cx) {
    cx.drawImage(bg, 1722, 55, 200, 205, 0, 0, 200, 205);
    // Key out the white canvas behind the cube so the model shows through where they overlap.
    const id = cx.getImageData(0, 0, 200, 205);
    for (let i = 0; i < id.data.length; i += 4) {
      const m = Math.min(id.data[i], id.data[i + 1], id.data[i + 2]);
      if (m > 244) id.data[i + 3] = Math.round((255 * (255 - m)) / 11);
    }
    cx.putImageData(id, 0, 0);
  }
  el('abs os-cover', box(1888, 46, 42, 240));
  const c = el('abs', { left: px(1232), top: px(55) });
  c.append(cube);
  el('abs os-panel', box(1452, 46, 438, 852), `
    <div class="os-head"><img src="${LOGO}" alt=""><b>Clanker Controller</b><span class="x">×</span></div>
    <div class="os-sec">
      <h3><span class="caret">▼</span>Selection (2 parts)</h3>
      <div class="os-part sel">${PART}COUPLING, V-BAND</div>
      <div class="os-part sel">${PART}CLAMP, 80MM</div>
      <div class="os-meta">Captured: isometric, section A-A, mass properties</div>
    </div>
    <div class="os-chat">
      <div class="os-you">The clamp loosens under vibration testing. Can we keep this coupling and still pass?</div>
      <div class="os-ai">
        <div class="who"><i></i>Claude Sonnet 5.5 · read 3 features</div>
        <p>The band clamp only preloads to 4.1 kN. At 180 Hz the joint slips once preload drops below 3.2 kN.</p>
        <table class="os-table">
          <tr><th>Option</th><th class="n">Preload</th><th class="n">Mass</th></tr>
          <tr class="hot"><td>Current clamp</td><td class="n">4.1 kN</td><td class="n">212 g</td></tr>
          <tr><td>M8 T-bolt, 12 Nm</td><td class="n">6.8 kN</td><td class="n">219 g</td></tr>
          <tr><td>Double band</td><td class="n">7.4 kN</td><td class="n">265 g</td></tr>
        </table>
        <p>The T-bolt keeps the coupling and adds 7 g.</p>
        <div class="os-actions"><span class="os-btn primary">Create feature</span><span class="os-btn">Compare in branch</span></div>
      </div>
    </div>
    <div class="os-compose">
      <div class="ph">Use the T-bolt and re-run the mate check</div>
      <div class="row"><span>Claude Sonnet 5.5 ▾</span><span class="sp"></span><span>2 parts</span><span class="send">${SEND}</span></div>
    </div>`);
  el('abs os-tile', box(1890, 552, 40, 40), `<img src="${LOGO}" alt="">`);
  // Clanker marks the parts it is reading, in Onshape's selection colours.
  el('abs os-reads', box(1010, 318, 176, 30), `<img src="${LOGO}" alt=""><span>Clanker reads these</span>`);
  el('abs os-reads-dot', box(1181, 275, 14, 14));
}

function wave(canvas: HTMLCanvasElement, seed: number, color: string, style: 'vocal' | 'bass' = 'vocal'): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const { width: w, height: h } = canvas;
  let s = seed;
  const rnd = (): number => ((s = (s * 16807) % 2147483647) / 2147483647);
  const bar = 18.38;
  // Vocal: phrases of 2 to 5 bars with breaths between them. Bass: one sustained note per bar with a pluck.
  const phrases: Array<readonly [number, number]> = [];
  let x0 = rnd() * bar;
  while (x0 < w) {
    const len = bar * (2 + Math.floor(rnd() * 4));
    phrases.push([x0, x0 + len]);
    x0 += len + bar * (0.5 + rnd());
  }
  ctx.fillStyle = color;
  for (let x = 0; x < w; x++) {
    let a: number;
    if (style === 'bass') {
      const t = (x % bar) / bar;
      a = 0.35 + 0.55 * Math.exp(-t * 3) + 0.06 * Math.sin(x * 0.9);
    } else {
      const p = phrases.find(([a0, a1]) => x >= a0 && x < a1);
      if (!p) {
        a = 0.02 + 0.02 * rnd();
      } else {
        const u = (x - p[0]) / (p[1] - p[0]);
        const shape = Math.sin(Math.PI * Math.min(1, u * 1.1)) ** 0.5;
        const syl = 0.55 + 0.45 * Math.abs(Math.sin(x * 0.21 + seed));
        a = shape * syl * (0.6 + 0.4 * rnd());
      }
    }
    const amp = (h / 2 - 2) * Math.min(1, a);
    ctx.fillRect(x, h / 2 - amp, 1, Math.max(1, amp * 2));
  }
}

function notes(canvas: HTMLCanvasElement, seed: number, color: string): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const { width: w, height: h } = canvas;
  let s = seed;
  const rnd = (): number => ((s = (s * 16807) % 2147483647) / 2147483647);
  ctx.fillStyle = color;
  for (let x = 2; x < w - 6; x += 9.19) {
    if (rnd() < 0.25) continue;
    const y = 6 + Math.floor(rnd() * 8) * ((h - 14) / 8);
    ctx.fillRect(Math.round(x), Math.round(y), Math.max(4, Math.round(9.19 * (rnd() < 0.3 ? 2 : 1)) - 2), 4);
  }
}

async function ableton(): Promise<void> {
  await background('src/ableton-live-12.png', 2559, 1364);
  stage.classList.add('al');
  const barX = (n: number): number => 420.5 + (n - 1) * 18.38;
  const lanes: ReadonlyArray<readonly [number, number]> = [[137, 236], [238, 337], [340, 438], [441, 539]];
  const clip = (
    lane: number,
    from: number,
    to: number,
    name: string,
    head: string,
    body: string,
    ink: string,
    kind: ClipKind,
    seed: number,
  ): void => {
    const [top, bottom] = lanes[lane];
    const x = Math.round(barX(from));
    const w = Math.round(barX(to) - barX(from));
    const d = el('abs al-clip', box(x, top + 1, w, bottom - top - 1));
    d.innerHTML = `<div class="hd" style="background:${head}">${name}</div>`;
    d.style.background = body;
    const cv = document.createElement('canvas');
    cv.width = w - 2;
    cv.height = bottom - top - 22;
    d.append(cv);
    if (kind === 'midi') notes(cv, seed, ink);
    else wave(cv, seed, ink, kind);
  };
  // Track colours come from the real track headers in the screenshot.
  clip(0, 1, 33, 'Kick Pattern', '#4e77d5', '#a9bdea', '#1d2f5c', 'midi', 7);
  clip(0, 33, 65, 'Kick Pattern', '#4e77d5', '#a9bdea', '#1d2f5c', 'midi', 7);
  clip(1, 17, 49, 'Juno Chords', '#d86fdc', '#ecb9ee', '#5a1f5d', 'midi', 31);
  clip(1, 49, 81, 'Juno Chords', '#d86fdc', '#ecb9ee', '#5a1f5d', 'midi', 31);
  clip(2, 9, 33, 'Vox_Take_04_Dry', '#b677c6', '#dcc0e4', '#3d1c47', 'vocal', 11);
  clip(2, 33, 57, 'Vox_Take_04_Dry', '#b677c6', '#dcc0e4', '#3d1c47', 'vocal', 13);
  clip(3, 1, 41, 'Sub_Bass_Live', '#3fc417', '#a6e591', '#174c08', 'bass', 5);
  clip(3, 41, 81, 'Sub_Bass_Live', '#3fc417', '#a6e591', '#174c08', 'bass', 9);
  if (BEFORE) return; // clips belong to the user's set; everything below is Clanker
  // Time selection on 3 Audio, bars 33 to 37, mirrored in the ruler like Live does.
  el('abs al-sel', box(Math.round(barX(33)), lanes[2][0] + 1, Math.round(barX(37) - barX(33)), lanes[2][1] - lanes[2][0] - 1));
  el('abs al-ruler-sel', box(Math.round(barX(33)), 110, Math.round(barX(37) - barX(33)), 4));

  // Device view: a Max for Live device on 3 Audio.
  el('abs al-device', box(14, 1112, 1150, 209), `
    <div class="al-dhead"><span class="al-power"></span>Clanker Controller<span class="sp"></span><span class="ic"></span><span class="ic"></span></div>
    <div class="al-body">
      <div class="al-col">
        <span class="al-lbl">Pointing at</span>
        <span class="al-val">3 Audio · Vox_Take_04_Dry</span>
        <span class="al-val">Bars 33.1.1 to 37.1.1 · 0:07.8</span>
        <div class="al-row" style="margin-top:4px"><span class="al-tog lock">Drums locked</span><span class="al-tog lock">Synth locked</span></div>
        <div class="al-row"><span class="al-tog on">Stems only</span><span class="al-tog">Write cues</span></div>
      </div>
      <div class="al-col">
        <div class="al-msg"><span class="who">You</span><br>The vocal gets harsh in the drop. Fix only that, don't touch my synths.</div>
        <div class="al-msg"><span class="who">Claude Sonnet 5.5</span><br>Found <b>+5.8 dB at 6.8 kHz</b> from bar 33.3. Proposed: EQ Eight bell, −4 dB, Q 3.2, automated on bars 33 to 37 only. Nothing else changes.</div>
      </div>
      <div class="al-col">
        <span class="al-lbl">Ask</span>
        <div class="al-field">Also check the sub on bar 41</div>
        <div class="al-row"><span class="al-tog on">Apply</span><span class="al-tog">Preview</span><span class="al-tog">Undo</span></div>
        <span class="al-val" style="color:#333">Claude Sonnet 5.5 · 12% used</span>
      </div>
    </div>`);
  el('abs', { ...box(1170, 1180, 600, 70), background: '#a5a5a5' });
  el('abs al-chain-hint', { left: px(1200), top: px(1204) }, 'Drop Audio Effects Here');
  // Status bar: the selected track is now 3 Audio.
  el('abs al-status', box(2440, 1335, 100, 22), '<span style="position:relative;top:2px;left:8px">3-Audio</span>');
}

void (host === 'ableton' ? ableton() : onshape())
  .then(() => document.fonts.ready)
  .then(() => {
    document.body.dataset.ready = '1';
  });
export {};
