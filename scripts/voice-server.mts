import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { LocalSttManager, DEFAULT_LOCAL_MODEL, modelById } = require('../extensions/chat/lib/local-stt.ts');
const { Parakeet } = require('../extensions/chat/lib/parakeet.ts');
const { createVoiceServer, DEFAULT_PORT, DEFAULT_HOST } = require('../extensions/chat/lib/voice-server.ts');

function parseArgs(argv: string[]) {
  const env = process.env;
  let host = env.CLANKER_VOICE_HOST || DEFAULT_HOST;
  let port = Number(env.CLANKER_VOICE_PORT || DEFAULT_PORT);
  let modelId = env.CLANKER_VOICE_MODEL || DEFAULT_LOCAL_MODEL;
  let dataDir = env.CLANKER_VOICE_DATA_DIR || path.join(os.homedir(), '.clanker-voice-models');
  let token = env.CLANKER_VOICE_TOKEN || '';
  let corsOrigin = env.CLANKER_VOICE_CORS || '';

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      console.log([
        'Clanker Voice Server — self-hosted OpenAI-compatible NVIDIA Parakeet transcription server',
        '',
        'Usage: node scripts/voice-server.mts [options]',
        '  --host <addr>      Bind address (default: 0.0.0.0, env: CLANKER_VOICE_HOST)',
        '  --port <num>       Port (default: 8378, env: CLANKER_VOICE_PORT)',
        '  --model <id>       parakeet-tdt-0.6b-v3 (default) or parakeet-unified-en-0.6b (env: CLANKER_VOICE_MODEL)',
        '  --data-dir <path>  Persistent model cache folder (env: CLANKER_VOICE_DATA_DIR)',
        '  --token <secret>   Optional Bearer API key (env: CLANKER_VOICE_TOKEN)',
        '  --cors <origin>    Optional CORS Access-Control-Allow-Origin header (env: CLANKER_VOICE_CORS)',
      ].join('\n'));
      process.exit(0);
    } else if (arg === '--host' && argv[i + 1]) host = argv[++i];
    else if (arg === '--port' && argv[i + 1]) port = Number(argv[++i]);
    else if (arg === '--model' && argv[i + 1]) modelId = argv[++i];
    else if (arg === '--data-dir' && argv[i + 1]) dataDir = argv[++i];
    else if (arg === '--token' && argv[i + 1]) token = argv[++i];
    else if (arg === '--cors' && argv[i + 1]) corsOrigin = argv[++i];
  }

  return { host, port, modelId, dataDir: path.resolve(dataDir), token, corsOrigin };
}

const opts = parseArgs(process.argv.slice(2));
const model = modelById(opts.modelId);
if (model.engine !== 'sherpa') {
  console.error(`Model "${opts.modelId}" is not a Parakeet model. Use "parakeet-tdt-0.6b-v3" or "parakeet-unified-en-0.6b".`);
  process.exit(2);
}

// Keep Parakeet permanently loaded in RAM while serving (`idleMs: 0`) for ~100-250 ms live latency.
const parakeet = new Parakeet({ idleMs: 0 });
const stt = new LocalSttManager({ rootDir: opts.dataDir, parakeet });
let ready = false;

const handle = await createVoiceServer({
  host: opts.host,
  port: opts.port,
  modelId: model.id,
  modelLabel: model.label,
  token: opts.token,
  corsOrigin: opts.corsOrigin,
  isReady: () => ready,
  transcribeWav: async (wav: Buffer) => {
    if (!ready) throw Object.assign(new Error('Parakeet model is still downloading or warming up.'), { status: 503 });
    return stt.transcribe(wav, { modelId: model.id });
  },
});

console.log(`[clanker-voice] Listening on http://${opts.host}:${handle.port}/v1 (model: ${model.id}, auth: ${opts.token ? 'Bearer token' : 'open/LAN'})`);

let lastLogPct = -10;
try {
  if (!stt.findRuntime(model.id) || !stt.isModelInstalled(model.id)) {
    console.log(`[clanker-voice] Installing sherpa-onnx + ${model.label} into ${opts.dataDir} (first run only)…`);
    await stt.install(model.id, (p: { message?: string; percent?: number }) => {
      const pct = typeof p.percent === 'number' ? Math.floor(p.percent) : null;
      if (pct === null || pct >= lastLogPct + 10 || pct === 100) {
        if (pct !== null) lastLogPct = pct;
        console.log(`[clanker-voice] ${p.message || 'Downloading…'}${pct !== null ? ` (${pct}%)` : ''}`);
      }
    });
  }
  stt.warm(model.id);
  ready = true;
  console.log(`[clanker-voice] Ready! Point Clanker Settings > Voice > Server to http://<your-server-ip>:${handle.port}/v1`);
} catch (err: any) {
  console.error(`[clanker-voice] Startup failed: ${err?.message || err}`);
  await handle.close();
  parakeet.stop();
  process.exit(1);
}

const shutdown = async () => {
  console.log('\n[clanker-voice] Shutting down…');
  ready = false;
  parakeet.stop();
  await handle.close();
  process.exit(0);
};
process.on('SIGINT', () => { void shutdown(); });
process.on('SIGTERM', () => { void shutdown(); });
