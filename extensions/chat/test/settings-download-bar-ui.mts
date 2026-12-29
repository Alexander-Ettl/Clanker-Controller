import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const { resolveMediaScriptPath } = createRequire(import.meta.url)('../lib/webview-assets.ts');
const media = path.resolve(fileURLToPath(new URL('../media/', import.meta.url)));
const outDir = path.resolve(fileURLToPath(new URL('../out/ui-review/', import.meta.url)));
fs.mkdirSync(outDir, { recursive: true });

const read = (file: string) => {
  const direct = path.join(media, file);
  if (fs.existsSync(direct)) return fs.readFileSync(direct, 'utf8');
  const compiled = resolveMediaScriptPath(file);
  if (compiled && fs.existsSync(compiled.file)) return fs.readFileSync(compiled.file, 'utf8');
  return fs.readFileSync(direct, 'utf8');
};

const html = `<!doctype html><meta charset="utf-8"><style>${['style.css', 'launcher.css', 'settings.css'].map(read).join('\n')}</style>
<body class="vscode-dark" style="margin:0;padding:12px;background:#18191c;width:760px"><div class="fs-modal" style="position:static;display:block"><div class="fs-modal-sheet glass"><div class="fs-modal-body" id="csBody"></div></div></div>
<script>window.sent = []; window.acquireVsCodeApi = () => ({ postMessage: (message) => window.sent.push(message) });</script>
<script>${read('agent-icons.js')}</script><script>${read('model-prompts.js')}</script><script>${read('voice-hotkey.js')}</script><script>${read('settings.js')}</script>
<script>window.api = window.initChatSettings({ vscode: window.acquireVsCodeApi(), body: document.getElementById('csBody') }); window.api.showTab('voice');</script>`;

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const page = await browser.newPage({ viewport: { width: 784, height: 960 } });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setContent(html);

  const models = [
    {
      id: 'parakeet-tdt-0.6b-v3',
      label: 'NVIDIA Parakeet v3',
      group: 'multilingual',
      languages: '25 European',
      engine: 'sherpa',
      recommended: true,
      quality: 5,
      speed: 5,
      footprint: 3,
      sizeMb: 672,
      ramGb: 1.3,
      description: 'Recommended default: fast live dictation across 25 European languages with punctuation. Dictionary applies with Format with LLM.',
      installed: true,
    },
    {
      id: 'parakeet-unified-en-0.6b',
      label: 'NVIDIA Parakeet EN',
      group: 'english',
      languages: 'English only',
      engine: 'sherpa',
      quality: 5,
      speed: 5,
      footprint: 3,
      sizeMb: 663,
      ramGb: 1.3,
      description: 'NVIDIA’s English-only model with punctuation and live dictation. Dictionary applies with Format with LLM.',
      installed: false,
    },
    {
      id: 'large-v3-turbo',
      label: 'Whisper Large v3 Turbo',
      group: 'multilingual',
      languages: '99+ global',
      quality: 4,
      speed: 3,
      footprint: 4,
      sizeMb: 574,
      ramGb: 1.6,
      description: 'Broadest language coverage (99+ languages) with custom voice dictionary prompting.',
      installed: false,
    },
    {
      id: 'small',
      label: 'Whisper Small',
      group: 'multilingual',
      languages: '99+ global',
      quality: 3,
      speed: 4,
      footprint: 1,
      sizeMb: 190,
      ramGb: 0.5,
      description: 'Lightweight multilingual fallback for low-RAM machines (~0.5 GB free RAM).',
      installed: false,
    },
  ];

  // Capture clean idle comparison table first with Parakeet v3 selected by default.
  await page.evaluate((list) => {
    (window as any).api.voice({
      provider: 'local',
      localModel: 'parakeet-tdt-0.6b-v3',
      groq: { source: 'none' },
      cloudflare: { source: 'none' },
      localStt: {
        busy: false,
        selectedModel: 'parakeet-tdt-0.6b-v3',
        runtime: { installed: true, source: 'managed', name: 'sherpa-onnx' },
        models: list,
        progress: null,
      },
    });
  }, models);
  await page.waitForTimeout(80);
  await page.locator('[data-role="voiceLocalPanel"]').screenshot({
    path: path.join(outDir, 'voice-local-model-table.png'),
  });

  // Verify clicking another row sends setVoiceLocalModel.
  await page.locator('[data-role="voiceLocalModel"] .cs-vm-row[data-model-id="large-v3-turbo"]').click();
  assert.ok(await page.evaluate(() => (window as any).sent.some((m: any) => m.type === 'setVoiceLocalModel' && m.model === 'large-v3-turbo')));

  const pushVoice = (progress: { stage: string; percent: number | null; message: string }) =>
    page.evaluate(({ prog, list }) => {
      (window as any).api.voice({
        provider: 'local',
        localModel: 'parakeet-unified-en-0.6b',
        groq: { source: 'none' },
        cloudflare: { source: 'none' },
        localStt: {
          busy: true,
          selectedModel: 'parakeet-unified-en-0.6b',
          runtime: { installed: true, source: 'managed', name: 'sherpa-onnx' },
          models: list,
          progress: prog,
        },
      });
    }, { prog: progress, list: models });

  await pushVoice({ stage: 'model', percent: 32, message: 'Downloading NVIDIA Parakeet EN (201 / 632 MB)…' });
  await page.waitForTimeout(320);

  const at32 = await page.evaluate(() => {
    const track = document.querySelector('[data-role="voiceLocalProgress"] .cs-progress-track')!.getBoundingClientRect();
    const bar = document.querySelector('[data-role="voiceLocalBar"]')!.getBoundingClientRect();
    const table = document.querySelector('[data-role="voiceLocalModel"]')!.getBoundingClientRect();
    const noteEl = document.querySelector('[data-role="voiceLocalNote"]')!;
    const note = noteEl.getBoundingClientRect();
    const notePadL = parseFloat(getComputedStyle(noteEl).paddingLeft) || 0;
    return {
      trackW: track.width,
      barW: bar.width,
      ratio: track.width ? bar.width / track.width : 0,
      trackLeftDelta: Math.abs(track.left - table.left),
      noteLeftDelta: Math.abs((note.left + notePadL) - table.left),
    };
  });
  assert.ok(at32.barW > 100 && Math.abs(at32.ratio - 0.32) < 0.04, `Expected ~32% visible bar width, got ${JSON.stringify(at32)}`);
  assert.ok(at32.trackLeftDelta <= 2, `Expected progress track aligned with model table, got ${JSON.stringify(at32)}`);
  assert.ok(at32.noteLeftDelta <= 2, `Expected note aligned with model table, got ${JSON.stringify(at32)}`);

  await page.locator('[data-role="voiceLocalPanel"]').screenshot({
    path: path.join(outDir, 'voice-local-download-bar.png'),
  });

  await pushVoice({ stage: 'model', percent: 75, message: 'Downloading NVIDIA Parakeet EN (474 / 632 MB)…' });
  await page.waitForTimeout(320);
  const at75 = await page.evaluate(() => {
    const track = document.querySelector('[data-role="voiceLocalProgress"] .cs-progress-track')!.getBoundingClientRect();
    const bar = document.querySelector('[data-role="voiceLocalBar"]')!.getBoundingClientRect();
    return { ratio: track.width ? bar.width / track.width : 0 };
  });
  assert.ok(Math.abs(at75.ratio - 0.75) < 0.04, `Expected ~75% visible bar width, got ${JSON.stringify(at75)}`);

  await pushVoice({ stage: 'runtime', percent: null, message: 'Cloning whisper.cpp source…' });
  await page.waitForTimeout(60);
  const indet = await page.evaluate(() => {
    const bar = document.querySelector('[data-role="voiceLocalBar"]') as HTMLElement;
    return { cls: bar.classList.contains('is-indeterminate'), w: bar.getBoundingClientRect().width };
  });
  assert.equal(indet.cls, true, 'Null percent enters indeterminate mode');
  assert.ok(indet.w > 80, `Indeterminate bar must be visible, got ${JSON.stringify(indet)}`);

  assert.deepEqual(errors, []);
  console.log('settings-download-bar-ui.mts PASS', JSON.stringify({ at32, at75, indet }));
} finally {
  await browser.close();
}
