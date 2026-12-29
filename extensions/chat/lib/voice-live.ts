'use strict';

// Direct live voice transcription engine.
// Streams 16 kHz mono s16le PCM from VoiceCapture into either:
//   1. Rolling VAD-guided utterances (works with Groq Whisper, Cloudflare, Custom, and Local whisper.cpp),
//      emitting interim text while speaking and committing punctuated phrases on short pauses (~650 ms).
//   2. Optional Cloudflare Workers AI Deepgram Nova-3 native WebSocket streaming when selected,
//      falling back automatically to rolling chunks if the WebSocket handshake cannot connect.

const { stitchLiveBoundary } = require('./voice-live-format.ts') as {
  stitchLiveBoundary: (committed: string, addition: string) => { committed: string; addition: string };
};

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
/** For a model on this computer that stays loaded: it answers in a fraction of a second and hears more of the sentence. */
const LOADED_MODEL_TIMING = Object.freeze({ interimIntervalMs: 500, maxUtteranceMs: 20000, eagerPauseMs: 250 });

// Hidden chunked transcription defaults for longer formatted dictations.
// Short recordings (< 15 s) never trigger a cut and stay on the whole-recording path.
const HIDDEN_MIN_CHUNK_MS = 15000;
const HIDDEN_MAX_CHUNK_MS = 28000;
const HIDDEN_PAUSE_CUT_MS = 400;
const HIDDEN_MIN_SPEECH_MS = 350;
const HIDDEN_SHORT_TAIL_MS = 1500;
const HIDDEN_MIN_TAIL_SPEECH_MS = 120;
const HIDDEN_REPROCESS_MAX_MS = 30000;
const HIDDEN_TAIL_PAD_MS = 550;
const HIDDEN_SILENCE_PREROLL_MS = 500;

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
  const stitched = stitchLiveBoundary(base, tail);
  return `${stitched.committed} ${stitched.addition}`;
}

function tailContextPrompt(basePrompt: string, committed: string): string {
  const tail = String(committed || '').trim().slice(-220).trim();
  if (!tail) return basePrompt;
  return basePrompt ? `${basePrompt}\n${tail}` : tail;
}

class LiveDictationSession {
  transcribeWav: (wav: Buffer, opts: { interim: boolean; prompt: string; signal: AbortSignal }) => Promise<string>;
  postProcess: ((text: string, opts: { interim: boolean }) => string) | null;
  onUpdate: (payload: { committed: string; interim: string; state: 'streaming' | 'committed' | 'final' }) => void;
  onError: (err: Error) => void;
  vocabularyPrompt: string;
  speechThreshold: number;
  preRollBytes: number;
  pauseCommitMs: number;
  minSpeechMs: number;
  maxUtteranceMs: number;
  eagerPauseMs: number;
  interimIntervalMs: number;
  now: () => number;

  committed: string;
  rawCommitted: string;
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
    postProcess = null,
    onUpdate,
    onError = () => {},
    vocabularyPrompt = '',
    isLocal = false,
    speechThreshold = DEFAULT_SPEECH_THRESHOLD,
    preRollMs = DEFAULT_PRE_ROLL_MS,
    pauseCommitMs = DEFAULT_PAUSE_COMMIT_MS,
    minSpeechMs = DEFAULT_MIN_SPEECH_MS,
    maxUtteranceMs = DEFAULT_MAX_UTTERANCE_MS,
    eagerPauseMs = pauseCommitMs,
    interimIntervalMs,
    now = () => Date.now(),
    cloudflareWs = null,
  }: Record<string, any>) {
    this.transcribeWav = transcribeWav;
    this.postProcess = typeof postProcess === 'function' ? postProcess : null;
    this.onUpdate = onUpdate || (() => {});
    this.onError = onError;
    this.vocabularyPrompt = String(vocabularyPrompt || '').trim();
    this.speechThreshold = speechThreshold;
    this.preRollBytes = Math.max(0, Math.round(preRollMs * BYTES_PER_MS));
    this.pauseCommitMs = pauseCommitMs;
    this.minSpeechMs = minSpeechMs;
    this.maxUtteranceMs = maxUtteranceMs;
    this.eagerPauseMs = eagerPauseMs;
    this.interimIntervalMs = Number.isFinite(interimIntervalMs)
      ? interimIntervalMs
      : (isLocal ? DEFAULT_LOCAL_INTERIM_MS : DEFAULT_CLOUD_INTERIM_MS);
    this.now = now;

    this.committed = '';
    this.rawCommitted = '';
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
            if (transcript) {
              this.rawCommitted = mergeLiveText(this.rawCommitted, transcript);
              const cleaned = this.applyPostProcess(transcript, false);
              this.committed = this.applyPostProcess(mergeLiveText(this.committed, cleaned), false);
            }
            this.interim = '';
            this.onUpdate({ committed: this.committed, interim: '', state: 'committed' });
          } else {
            this.interim = this.applyPostProcess(transcript, true);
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
    // Past half of the limit a short breath is enough, so that the limit rarely cuts through a word.
    const pauseMs = utteranceMs >= this.maxUtteranceMs / 2 ? Math.min(this.eagerPauseMs, this.pauseCommitMs) : this.pauseCommitMs;
    const shouldCommitPause = this.silenceMs >= pauseMs && this.speechMs >= this.minSpeechMs;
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

  applyPostProcess(text: string, interim: boolean): string {
    const clean = String(text || '').trim();
    if (!clean || !this.postProcess) return clean;
    try { return String(this.postProcess(clean, { interim }) || clean).trim(); }
    catch { return clean; }
  }

  /** Returns the current hovering transcription so it can move seamlessly to another chat or pop-out window. */
  snapshot(): { committed: string; interim: string } {
    return { committed: this.committed, interim: this.interim };
  }

  /** Applies a live user edit to the committed (white) portion while dictation keeps running. */
  setCommitted(editedText: string) {
    if (this.cancelled || this.finished) return;
    this.committed = String(editedText || '').trim();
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
        const clean = this.applyPostProcess(String(text || '').trim(), true);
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
        const rawClean = String(text || '').trim();
        if (rawClean) {
          this.rawCommitted = mergeLiveText(this.rawCommitted, rawClean);
          const clean = this.applyPostProcess(rawClean, false);
          this.committed = this.applyPostProcess(mergeLiveText(this.committed, clean), false);
        }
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
        this.rawCommitted = mergeLiveText(this.rawCommitted, this.interim);
        this.committed = this.applyPostProcess(mergeLiveText(this.committed, this.interim), false);
        this.interim = '';
      }
      this.onUpdate({ committed: this.committed, interim: '', state: 'final' });
      return { text: this.committed, rawTranscript: this.rawCommitted || this.committed };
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
      this.rawCommitted = mergeLiveText(this.rawCommitted, this.interim);
      this.committed = this.applyPostProcess(mergeLiveText(this.committed, this.interim), false);
      this.interim = '';
    }
    this.onUpdate({ committed: this.committed, interim: '', state: 'final' });
    return { text: this.committed, rawTranscript: this.rawCommitted || this.committed };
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
    this.rawCommitted = '';
    this.interim = '';
  }
}

interface HiddenFrame {
  pcm: Buffer;
  ms: number;
  speaking: boolean;
}

interface HiddenFinishResult {
  used: boolean;
  text: string;
  chunkCount: number;
  reprocessedTail: boolean;
  droppedSilentTail: boolean;
  error: Error | null;
}

/**
 * Hidden background chunked transcription for formatted dictations.
 *
 * - Short recordings (< minChunkMs, default 15 s) never dispatch a chunk; finish() returns
 *   `{ used: false }` so the caller runs the standard whole-recording path untouched.
 * - Longer recordings cut midway through natural quiet pauses (>= 400 ms after 15 s) or at
 *   28 s max, transcribing sequentially while carrying forward up to 220 chars of context.
 * - On Stop, silent/subsecond tails are dropped (preventing Whisper "Thank you" hallucinations),
 *   and short uncertain speech tails (< 1.5 s) are reprocessed concatenated with the previous
 *   chunk so the ending keeps full sentence context.
 * - Any chunk failure marks the session failed and returns `{ used: false }` on finish() so the
 *   caller transparently falls back to the archived seg-*.wav files on disk.
 */
class HiddenDictationSession {
  transcribeWav: (wav: Buffer, opts: { prompt: string; signal: AbortSignal }) => Promise<string>;
  detectSpeechEnd: ((wav: Buffer, signal: AbortSignal) => Promise<number | null>) | null;
  vocabularyPrompt: string;
  speechThreshold: number;
  minChunkMs: number;
  maxChunkMs: number;
  pauseCutMs: number;
  minSpeechMs: number;
  shortTailMs: number;
  minTailSpeechMs: number;
  reprocessMaxMs: number;

  frames: HiddenFrame[];
  bufferedMs: number;
  bufferedSpeechMs: number;
  silenceMs: number;
  committed: string;
  lastEntry: { baseCommitted: string; text: string } | null;
  lastChunkPcm: Buffer | null;
  chunkCount: number;
  queue: Promise<void>;
  controllers: Set<AbortController>;
  cancelled: boolean;
  finished: boolean;
  failed: boolean;
  lastError: Error | null;

  constructor({
    transcribeWav,
    detectSpeechEnd = null,
    vocabularyPrompt = '',
    speechThreshold = DEFAULT_SPEECH_THRESHOLD,
    minChunkMs = HIDDEN_MIN_CHUNK_MS,
    maxChunkMs = HIDDEN_MAX_CHUNK_MS,
    pauseCutMs = HIDDEN_PAUSE_CUT_MS,
    minSpeechMs = HIDDEN_MIN_SPEECH_MS,
    shortTailMs = HIDDEN_SHORT_TAIL_MS,
    minTailSpeechMs = HIDDEN_MIN_TAIL_SPEECH_MS,
    reprocessMaxMs = HIDDEN_REPROCESS_MAX_MS,
  }: Record<string, any>) {
    this.transcribeWav = transcribeWav;
    this.detectSpeechEnd = typeof detectSpeechEnd === 'function' ? detectSpeechEnd : null;
    this.vocabularyPrompt = String(vocabularyPrompt || '').trim();
    this.speechThreshold = speechThreshold;
    this.minChunkMs = minChunkMs;
    this.maxChunkMs = maxChunkMs;
    this.pauseCutMs = pauseCutMs;
    this.minSpeechMs = minSpeechMs;
    this.shortTailMs = shortTailMs;
    this.minTailSpeechMs = minTailSpeechMs;
    this.reprocessMaxMs = reprocessMaxMs;

    this.frames = [];
    this.bufferedMs = 0;
    this.bufferedSpeechMs = 0;
    this.silenceMs = 0;
    this.committed = '';
    this.lastEntry = null;
    this.lastChunkPcm = null;
    this.chunkCount = 0;
    this.queue = Promise.resolve();
    this.controllers = new Set();
    this.cancelled = false;
    this.finished = false;
    this.failed = false;
    this.lastError = null;
  }

  /** Feed a raw 16 kHz mono s16le PCM chunk + adaptive meter level from VoiceCapture. */
  push(pcm: Buffer, levels: { level?: number; displayLevel?: number } = {}) {
    if (this.cancelled || this.finished || this.failed || !pcm || !pcm.length) return;
    const chunk = Buffer.from(pcm);
    const ms = chunk.length / BYTES_PER_MS;
    const level = Math.max(Number(levels.level) || 0, Number(levels.displayLevel) || 0);
    const speaking = level >= this.speechThreshold;

    this.frames.push({ pcm: chunk, ms, speaking });
    this.bufferedMs += ms;
    if (speaking) {
      this.bufferedSpeechMs += ms;
      this.silenceMs = 0;
    } else {
      this.silenceMs += ms;
    }

    // Keep memory bounded if the mic sits idle in pure silence for a long time.
    if (this.bufferedSpeechMs < this.minSpeechMs) {
      if (this.bufferedMs > this.maxChunkMs && this.bufferedSpeechMs === 0) {
        this.trimLeadingSilence(HIDDEN_SILENCE_PREROLL_MS);
      }
      return;
    }

    const shouldCutPause = this.bufferedMs >= this.minChunkMs && this.silenceMs >= this.pauseCutMs;
    const shouldCutMax = this.bufferedMs >= this.maxChunkMs;
    if (shouldCutPause || shouldCutMax) {
      this.cutAndDispatch(shouldCutPause ? this.silenceMs / 2 : Math.min(this.silenceMs / 2, 200));
    }
  }

  trimLeadingSilence(keepMs: number) {
    while (this.frames.length > 1 && this.bufferedMs - this.frames[0].ms >= keepMs && !this.frames[0].speaking) {
      const dropped = this.frames.shift()!;
      this.bufferedMs -= dropped.ms;
      this.silenceMs = Math.max(0, this.silenceMs - dropped.ms);
    }
  }

  /** Splits buffered frames leaving `keepTrailingQuietMs` of trailing silence for the next chunk. */
  cutAndDispatch(keepTrailingQuietMs: number) {
    let keepCount = 0;
    let keptMs = 0;
    if (keepTrailingQuietMs > 0) {
      for (let i = this.frames.length - 1; i >= 0; i--) {
        const frame = this.frames[i];
        if (frame.speaking) break;
        if (keptMs + frame.ms > keepTrailingQuietMs && keepCount > 0) break;
        keptMs += frame.ms;
        keepCount++;
      }
    }
    const splitAt = Math.max(1, this.frames.length - keepCount);
    const outgoing = this.frames.slice(0, splitAt);
    const remaining = this.frames.slice(splitAt);

    this.frames = remaining;
    this.bufferedMs = remaining.reduce((sum, f) => sum + f.ms, 0);
    this.bufferedSpeechMs = remaining.reduce((sum, f) => sum + (f.speaking ? f.ms : 0), 0);
    this.silenceMs = remaining.every((f) => !f.speaking) ? this.bufferedMs : 0;

    const pcm = Buffer.concat(outgoing.map((f) => f.pcm));
    this.dispatchChunk(pcm);
  }

  dispatchChunk(pcm: Buffer) {
    this.chunkCount++;
    this.lastChunkPcm = pcm;
    const wav = pcmToWav(pcm);

    this.queue = this.queue.then(async () => {
      if (this.cancelled || this.failed) return;
      const controller = new AbortController();
      this.controllers.add(controller);
      try {
        const baseCommitted = this.committed;
        const prompt = tailContextPrompt(this.vocabularyPrompt, baseCommitted);
        const text = await this.transcribeWav(wav, { prompt, signal: controller.signal });
        if (this.cancelled || this.failed) return;
        const clean = String(text || '').trim();
        this.lastEntry = { baseCommitted, text: clean };
        if (clean) this.committed = mergeLiveText(baseCommitted, clean);
      } catch (err: any) {
        if (!this.cancelled && err?.name !== 'AbortError') {
          this.failed = true;
          this.lastError = err instanceof Error ? err : new Error(String(err));
        }
      } finally {
        this.controllers.delete(controller);
      }
    });
  }

  /**
   * Stops accepting audio, awaits background chunks, and resolves any remaining speech tail.
   * Returns `{ used: false }` if no background chunks were dispatched (short recording) or if any
   * chunk failed (caller should fall back to transcribing archived seg-*.wav on disk).
   */
  async finish(): Promise<HiddenFinishResult> {
    if (this.cancelled) {
      return { used: false, text: '', chunkCount: this.chunkCount, reprocessedTail: false, droppedSilentTail: false, error: null };
    }
    this.finished = true;

    if (this.chunkCount === 0 || this.failed) {
      this.clearBuffers();
      await this.queue;
      return { used: false, text: '', chunkCount: this.chunkCount, reprocessedTail: false, droppedSilentTail: false, error: this.lastError };
    }

    const tailPcm = this.frames.length ? Buffer.concat(this.frames.map((f) => f.pcm)) : Buffer.alloc(0);
    const tailMs = this.bufferedMs;
    const tailSpeechMs = this.bufferedSpeechMs;
    const prevChunkPcm = this.lastChunkPcm;
    this.clearBuffers();

    await this.queue;
    if (this.cancelled || this.failed) {
      return { used: false, text: '', chunkCount: this.chunkCount, reprocessedTail: false, droppedSilentTail: false, error: this.lastError };
    }

    let droppedSilentTail = false;
    let reprocessedTail = false;

    if (tailPcm.length > 0 && tailMs >= 80) {
      const controller = new AbortController();
      this.controllers.add(controller);
      try {
        let detectedEndSec: number | null = null;
        if (this.detectSpeechEnd) {
          try {
            detectedEndSec = await this.detectSpeechEnd(pcmToWav(tailPcm), controller.signal);
          } catch {
            controller.signal.throwIfAborted();
            detectedEndSec = null;
          }
        }

        if (detectedEndSec === 0 || (detectedEndSec === null && tailSpeechMs < this.minTailSpeechMs)) {
          droppedSilentTail = true;
        } else {
          // Trim trailing silence in memory first when VAD reported the exact speech end.
          let sendPcm = tailPcm;
          if (typeof detectedEndSec === 'number' && Number.isFinite(detectedEndSec) && detectedEndSec > 0) {
            const keepBytes = Math.min(tailPcm.length, Math.ceil((detectedEndSec * 1000 + HIDDEN_TAIL_PAD_MS) * BYTES_PER_MS));
            const aligned = keepBytes - (keepBytes % 2);
            if (aligned >= Math.round(200 * BYTES_PER_MS)) sendPcm = tailPcm.subarray(0, aligned);
          }
          const effectiveTailMs = sendPcm.length / BYTES_PER_MS;
          const detectedSpeechShort = typeof detectedEndSec === 'number' && Number.isFinite(detectedEndSec) && detectedEndSec > 0 && detectedEndSec * 1000 < 1000;
          const isShortTail = effectiveTailMs < this.shortTailMs || detectedSpeechShort;
          const combinedMs = prevChunkPcm ? (prevChunkPcm.length + sendPcm.length) / BYTES_PER_MS : Infinity;

          if (isShortTail && prevChunkPcm && this.lastEntry && combinedMs <= this.reprocessMaxMs) {
            // Reprocess short/uncertain ending attached to the preceding chunk so Whisper keeps full context.
            const combined = Buffer.concat([prevChunkPcm, sendPcm]);
            const prompt = tailContextPrompt(this.vocabularyPrompt, this.lastEntry.baseCommitted);
            const text = await this.transcribeWav(pcmToWav(combined), { prompt, signal: controller.signal });
            if (this.cancelled) {
              return { used: false, text: '', chunkCount: this.chunkCount, reprocessedTail: false, droppedSilentTail: false, error: null };
            }
            const clean = String(text || '').trim();
            this.committed = clean ? mergeLiveText(this.lastEntry.baseCommitted, clean) : this.lastEntry.baseCommitted;
            reprocessedTail = true;
          } else {
            const prompt = tailContextPrompt(this.vocabularyPrompt, this.committed);
            const text = await this.transcribeWav(pcmToWav(sendPcm), { prompt, signal: controller.signal });
            if (this.cancelled) {
              return { used: false, text: '', chunkCount: this.chunkCount, reprocessedTail: false, droppedSilentTail: false, error: null };
            }
            const clean = String(text || '').trim();
            if (clean) this.committed = mergeLiveText(this.committed, clean);
          }
        }
      } catch (err: any) {
        if (!this.cancelled && err?.name !== 'AbortError') {
          this.failed = true;
          this.lastError = err instanceof Error ? err : new Error(String(err));
        }
        return { used: false, text: '', chunkCount: this.chunkCount, reprocessedTail: false, droppedSilentTail: false, error: this.lastError };
      } finally {
        this.controllers.delete(controller);
      }
    } else if (tailPcm.length > 0) {
      droppedSilentTail = true;
    }

    return {
      used: true,
      text: this.committed,
      chunkCount: this.chunkCount,
      reprocessedTail,
      droppedSilentTail,
      error: null,
    };
  }

  clearBuffers() {
    this.frames = [];
    this.bufferedMs = 0;
    this.bufferedSpeechMs = 0;
    this.silenceMs = 0;
    this.lastChunkPcm = null;
  }

  cancel() {
    this.cancelled = true;
    this.finished = true;
    for (const c of this.controllers) {
      try { c.abort(); } catch { /* ignore */ }
    }
    this.controllers.clear();
    this.clearBuffers();
    this.committed = '';
    this.lastEntry = null;
  }
}

module.exports = {
  SAMPLE_RATE,
  BYTES_PER_MS,
  pcmToWav,
  mergeLiveText,
  tailContextPrompt,
  LOADED_MODEL_TIMING,
  HIDDEN_MIN_CHUNK_MS,
  HIDDEN_MAX_CHUNK_MS,
  HIDDEN_PAUSE_CUT_MS,
  HIDDEN_SHORT_TAIL_MS,
  LiveDictationSession,
  HiddenDictationSession,
};
