'use strict';

// Direct live voice transcription engine.
// Streams 16 kHz mono s16le PCM from VoiceCapture into either:
//   1. Rolling VAD-guided utterances (works with Groq Whisper, Cloudflare, Custom, and Local whisper.cpp),
//      emitting interim text while speaking and committing punctuated phrases on short pauses (~650 ms).
//   2. Optional Cloudflare Workers AI Deepgram Nova-3 native WebSocket streaming when selected,
//      falling back automatically to rolling chunks if the WebSocket handshake cannot connect.

const SAMPLE_RATE = 16000;
const BYTES_PER_SAMPLE = 2;
const BYTES_PER_MS = (SAMPLE_RATE * BYTES_PER_SAMPLE) / 1000; // 32 bytes/ms

const DEFAULT_SPEECH_THRESHOLD = 0.12;
const DEFAULT_PRE_ROLL_MS = 350;
const DEFAULT_PAUSE_COMMIT_MS = 650;
const DEFAULT_MIN_SPEECH_MS = 280;
const DEFAULT_MAX_UTTERANCE_MS = 12000;
const DEFAULT_CLOUD_INTERIM_MS = 950;
const DEFAULT_LOCAL_INTERIM_MS = 1750;

/** Wraps raw 16-bit signed little-endian mono PCM in a standard 44-byte RIFF/WAVE header in memory. */
function pcmToWav(pcm: Buffer, sampleRate = SAMPLE_RATE): Buffer {
  const dataBytes = pcm.length - (pcm.length % 2);
  const header = Buffer.allocUnsafe(44);
  header.write('RIFF', 0, 4, 'ascii');
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write('WAVE', 8, 4, 'ascii');
  header.write('fmt ', 12, 4, 'ascii');
  header.writeUInt32LE(16, 16); // PCM fmt chunk size
  header.writeUInt16LE(1, 20); // PCM format
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * BYTES_PER_SAMPLE, 28); // byte rate
  header.writeUInt16LE(BYTES_PER_SAMPLE, 32); // block align
  header.writeUInt16LE(16, 34); // bits per sample
  header.write('data', 36, 4, 'ascii');
  header.writeUInt32LE(dataBytes, 40);
  return Buffer.concat([header, pcm.subarray(0, dataBytes)]);
}

function normalizeWord(word: string): string {
  return word.toLowerCase().replace(/^[^a-z0-9äöüß]+|[^a-z0-9äöüß]+$/gi, '');
}

/**
 * Joins a newly transcribed live utterance onto `committed` text, removing 1–4 overlapping
 * boundary words if the audio pre-roll caused the trailing words of the prior phrase to repeat.
 */
function mergeLiveText(committed: string, addition: string): string {
  const base = String(committed || '').trim();
  const next = String(addition || '').trim();
  if (!next) return base;
  if (!base) return next;

  const baseWords = base.split(/\s+/);
  const nextWords = next.split(/\s+/);
  const maxOverlap = Math.min(4, baseWords.length, nextWords.length);
  let overlap = 0;
  for (let n = maxOverlap; n >= 1; n--) {
    let matches = true;
    for (let i = 0; i < n; i++) {
      const a = normalizeWord(baseWords[baseWords.length - n + i]);
      const b = normalizeWord(nextWords[i]);
      if (!a || a !== b) {
        matches = false;
        break;
      }
    }
    if (matches) {
      overlap = n;
      break;
    }
  }

  const tail = overlap > 0 ? nextWords.slice(overlap).join(' ') : next;
  if (!tail) return base;
  if (/^[,.;:!?)\]}]/.test(tail)) return `${base}${tail}`;
  return `${base} ${tail}`;
}

function tailContextPrompt(basePrompt: string, committed: string): string {
  const tail = String(committed || '').trim().slice(-220).trim();
  if (!tail) return basePrompt;
  return basePrompt ? `${basePrompt}\n${tail}` : tail;
}

class LiveDictationSession {
  transcribeWav: (wav: Buffer, opts: { interim: boolean; prompt: string; signal: AbortSignal }) => Promise<string>;
  onUpdate: (payload: { committed: string; interim: string; state: 'streaming' | 'committed' | 'final' }) => void;
  onError: (err: Error) => void;
  vocabularyPrompt: string;
  speechThreshold: number;
  preRollBytes: number;
  pauseCommitMs: number;
  minSpeechMs: number;
  maxUtteranceMs: number;
  interimIntervalMs: number;
  now: () => number;

  committed: string;
  interim: string;
  preRollChunks: Buffer[];
  preRollSize: number;
  utteranceChunks: Buffer[];
  utteranceBytes: number;
  speechMs: number;
  silenceMs: number;
  inSpeech: boolean;
  lastInterimAt: number;
  lastInterimBytes: number;
  inFlightInterim: boolean;
  interimController: AbortController | null;
  commitQueue: Promise<void>;
  commitControllers: Set<AbortController>;
  cancelled: boolean;
  finished: boolean;

  // Optional native WebSocket transport (Cloudflare Workers AI Deepgram Nova-3)
  ws: any;
  wsReady: boolean;
  wsFailed: boolean;
  wsCloseResolver: (() => void) | null;
  wsConfig: { accountId: string; apiToken: string; model: string; WebSocketImpl?: any } | null;

  constructor({
    transcribeWav,
    onUpdate,
    onError = () => {},
    vocabularyPrompt = '',
    isLocal = false,
    speechThreshold = DEFAULT_SPEECH_THRESHOLD,
    preRollMs = DEFAULT_PRE_ROLL_MS,
    pauseCommitMs = DEFAULT_PAUSE_COMMIT_MS,
    minSpeechMs = DEFAULT_MIN_SPEECH_MS,
    maxUtteranceMs = DEFAULT_MAX_UTTERANCE_MS,
    interimIntervalMs,
    now = () => Date.now(),
    cloudflareWs = null,
  }: Record<string, any>) {
    this.transcribeWav = transcribeWav;
    this.onUpdate = onUpdate || (() => {});
    this.onError = onError;
    this.vocabularyPrompt = String(vocabularyPrompt || '').trim();
    this.speechThreshold = speechThreshold;
    this.preRollBytes = Math.max(0, Math.round(preRollMs * BYTES_PER_MS));
    this.pauseCommitMs = pauseCommitMs;
    this.minSpeechMs = minSpeechMs;
    this.maxUtteranceMs = maxUtteranceMs;
    this.interimIntervalMs = Number.isFinite(interimIntervalMs)
      ? interimIntervalMs
      : (isLocal ? DEFAULT_LOCAL_INTERIM_MS : DEFAULT_CLOUD_INTERIM_MS);
    this.now = now;

    this.committed = '';
    this.interim = '';
    this.preRollChunks = [];
    this.preRollSize = 0;
    this.utteranceChunks = [];
    this.utteranceBytes = 0;
    this.speechMs = 0;
    this.silenceMs = 0;
    this.inSpeech = false;
    this.lastInterimAt = 0;
    this.lastInterimBytes = 0;
    this.inFlightInterim = false;
    this.interimController = null;
    this.commitQueue = Promise.resolve();
    this.commitControllers = new Set();
    this.cancelled = false;
    this.finished = false;

    this.ws = null;
    this.wsReady = false;
    this.wsFailed = false;
    this.wsCloseResolver = null;
    this.wsConfig = cloudflareWs || null;

    if (this.wsConfig) this.tryStartCloudflareWs();
  }

  tryStartCloudflareWs() {
    const cfg = this.wsConfig;
    if (!cfg || !cfg.accountId || !cfg.apiToken || !cfg.model) {
      this.wsFailed = true;
      return;
    }
    const WsCtor = cfg.WebSocketImpl || (globalThis as any).WebSocket;
    if (typeof WsCtor !== 'function') {
      this.wsFailed = true;
      return;
    }
    try {
      const qs = new URLSearchParams({
        encoding: 'linear16',
        sample_rate: String(SAMPLE_RATE),
        interim_results: 'true',
        punctuate: 'true',
        smart_format: 'true',
      });
      const url = `wss://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(cfg.accountId)}/ai/run/${cfg.model}?${qs.toString()}`;
      const ws = new WsCtor(url, { headers: { Authorization: `Bearer ${cfg.apiToken}` } });
      this.ws = ws;
      ws.addEventListener?.('open', () => {
        if (this.cancelled || this.finished) {
          try { ws.close(); } catch { /* ignore */ }
          return;
        }
        this.wsReady = true;
      });
      ws.addEventListener?.('message', (event: any) => {
        if (this.cancelled) return;
        try {
          const raw = typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString('utf8');
          const msg = JSON.parse(raw);
          const alt = msg?.channel?.alternatives?.[0] || msg?.results?.channels?.[0]?.alternatives?.[0];
          const transcript = String(alt?.transcript ?? msg?.transcript ?? msg?.text ?? '').trim();
          const isFinal = Boolean(msg?.is_final || msg?.speech_final || msg?.type === 'final');
          if (!transcript && !isFinal) return;
          if (isFinal) {
            if (transcript) this.committed = mergeLiveText(this.committed, transcript);
            this.interim = '';
            this.onUpdate({ committed: this.committed, interim: '', state: 'committed' });
          } else {
            this.interim = transcript;
            this.onUpdate({ committed: this.committed, interim: this.interim, state: 'streaming' });
          }
        } catch { /* ignore non-JSON frames */ }
      });
      ws.addEventListener?.('error', () => {
        this.wsReady = false;
        this.wsFailed = true;
        this.wsCloseResolver?.();
        this.wsCloseResolver = null;
      });
      ws.addEventListener?.('close', () => {
        this.wsReady = false;
        this.wsCloseResolver?.();
        this.wsCloseResolver = null;
      });
    } catch {
      this.ws = null;
      this.wsReady = false;
      this.wsFailed = true;
    }
  }

  pushPreRoll(chunk: Buffer) {
    if (!this.preRollBytes) return;
    this.preRollChunks.push(chunk);
    this.preRollSize += chunk.length;
    while (this.preRollSize > this.preRollBytes && this.preRollChunks.length > 1) {
      const dropped = this.preRollChunks.shift()!;
      this.preRollSize -= dropped.length;
    }
  }

  /** Feed a raw 16 kHz mono s16le PCM chunk + adaptive meter level from VoiceCapture. */
  push(pcm: Buffer, levels: { level?: number; displayLevel?: number } = {}) {
    if (this.cancelled || this.finished || !pcm || !pcm.length) return;
    const chunk = Buffer.from(pcm);

    if (this.ws && this.wsReady && !this.wsFailed) {
      try {
        this.ws.send(chunk);
        return;
      } catch {
        this.wsReady = false;
        this.wsFailed = true;
      }
    }

    const durationMs = chunk.length / BYTES_PER_MS;
    const level = Math.max(Number(levels.level) || 0, Number(levels.displayLevel) || 0);
    const speaking = level >= this.speechThreshold;

    if (!this.inSpeech) {
      if (!speaking) {
        this.pushPreRoll(chunk);
        return;
      }
      this.inSpeech = true;
      this.speechMs = durationMs;
      this.silenceMs = 0;
      this.utteranceChunks = [...this.preRollChunks, chunk];
      this.utteranceBytes = this.preRollSize + chunk.length;
      this.preRollChunks = [];
      this.preRollSize = 0;
      this.lastInterimAt = this.now();
      this.lastInterimBytes = 0;
      return;
    }

    this.utteranceChunks.push(chunk);
    this.utteranceBytes += chunk.length;

    if (speaking) {
      this.speechMs += durationMs;
      this.silenceMs = 0;
    } else {
      this.silenceMs += durationMs;
    }

    const utteranceMs = this.utteranceBytes / BYTES_PER_MS;
    const shouldCommitPause = this.silenceMs >= this.pauseCommitMs && this.speechMs >= this.minSpeechMs;
    const shouldCommitMax = utteranceMs >= this.maxUtteranceMs;

    if (shouldCommitPause || shouldCommitMax) {
      this.flushUtterance();
      return;
    }

    const now = this.now();
    const enoughNewAudio = this.utteranceBytes - this.lastInterimBytes >= Math.round(300 * BYTES_PER_MS);
    if (
      !this.inFlightInterim
      && this.speechMs >= this.minSpeechMs
      && enoughNewAudio
      && now - this.lastInterimAt >= this.interimIntervalMs
    ) {
      this.requestInterim();
    }
  }

  requestInterim() {
    if (this.cancelled || this.finished || this.inFlightInterim || !this.utteranceChunks.length) return;
    const snapshot = Buffer.concat(this.utteranceChunks);
    this.lastInterimAt = this.now();
    this.lastInterimBytes = snapshot.length;
    this.inFlightInterim = true;
    const controller = new AbortController();
    this.interimController = controller;
    const wav = pcmToWav(snapshot);
    const prompt = tailContextPrompt(this.vocabularyPrompt, this.committed);

    void this.transcribeWav(wav, { interim: true, prompt, signal: controller.signal })
      .then((text) => {
        if (this.cancelled || this.finished || controller.signal.aborted) return;
        const clean = String(text || '').trim();
        if (clean) {
          this.interim = clean;
          this.onUpdate({ committed: this.committed, interim: this.interim, state: 'streaming' });
        }
      })
      .catch(() => { /* transient interim errors are ignored; the final commit retries cleanly */ })
      .finally(() => {
        if (this.interimController === controller) this.interimController = null;
        this.inFlightInterim = false;
      });
  }

  flushUtterance() {
    if (!this.utteranceChunks.length || this.speechMs < this.minSpeechMs) {
      this.resetUtterance();
      return;
    }
    const pcm = Buffer.concat(this.utteranceChunks);
    this.resetUtterance();
    this.abortInterim();
    const wav = pcmToWav(pcm);

    this.commitQueue = this.commitQueue.then(async () => {
      if (this.cancelled) return;
      const controller = new AbortController();
      this.commitControllers.add(controller);
      try {
        const prompt = tailContextPrompt(this.vocabularyPrompt, this.committed);
        const text = await this.transcribeWav(wav, { interim: false, prompt, signal: controller.signal });
        if (this.cancelled) return;
        const clean = String(text || '').trim();
        if (clean) this.committed = mergeLiveText(this.committed, clean);
        this.interim = '';
        this.onUpdate({ committed: this.committed, interim: '', state: 'committed' });
      } catch (err: any) {
        if (!this.cancelled && err?.name !== 'AbortError') {
          this.onError(err instanceof Error ? err : new Error(String(err)));
        }
      } finally {
        this.commitControllers.delete(controller);
      }
    });
  }

  resetUtterance() {
    this.utteranceChunks = [];
    this.utteranceBytes = 0;
    this.speechMs = 0;
    this.silenceMs = 0;
    this.inSpeech = false;
    this.lastInterimBytes = 0;
  }

  abortInterim() {
    if (this.interimController) {
      try { this.interimController.abort(); } catch { /* ignore */ }
      this.interimController = null;
      this.inFlightInterim = false;
    }
  }

  async finish(): Promise<{ text: string; rawTranscript: string }> {
    if (this.cancelled) return { text: '', rawTranscript: '' };
    this.finished = true;

    if (this.ws && this.wsReady && !this.wsFailed) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          this.wsCloseResolver = null;
          try { this.ws?.close(); } catch { /* ignore */ }
          resolve();
        }, 1200);
        this.wsCloseResolver = () => {
          clearTimeout(timer);
          resolve();
        };
        try {
          this.ws.send(JSON.stringify({ type: 'CloseStream' }));
        } catch {
          clearTimeout(timer);
          this.wsCloseResolver = null;
          resolve();
        }
      });
      if (this.interim) {
        this.committed = mergeLiveText(this.committed, this.interim);
        this.interim = '';
      }
      this.onUpdate({ committed: this.committed, interim: '', state: 'final' });
      return { text: this.committed, rawTranscript: this.committed };
    }

    // Flush any remaining audio captured since the last pause commit.
    if (this.utteranceChunks.length && this.speechMs >= Math.min(200, this.minSpeechMs)) {
      this.flushUtterance();
    } else {
      this.abortInterim();
      this.resetUtterance();
    }
    await this.commitQueue;
    if (this.interim) {
      this.committed = mergeLiveText(this.committed, this.interim);
      this.interim = '';
    }
    this.onUpdate({ committed: this.committed, interim: '', state: 'final' });
    return { text: this.committed, rawTranscript: this.committed };
  }

  cancel() {
    this.cancelled = true;
    this.finished = true;
    this.abortInterim();
    for (const c of this.commitControllers) {
      try { c.abort(); } catch { /* ignore */ }
    }
    this.commitControllers.clear();
    if (this.ws) {
      try { this.ws.close(); } catch { /* ignore */ }
      this.ws = null;
      this.wsReady = false;
    }
    this.wsCloseResolver?.();
    this.wsCloseResolver = null;
    this.resetUtterance();
    this.preRollChunks = [];
    this.preRollSize = 0;
    this.committed = '';
    this.interim = '';
  }
}

module.exports = {
  SAMPLE_RATE,
  BYTES_PER_MS,
  pcmToWav,
  mergeLiveText,
  LiveDictationSession,
};
