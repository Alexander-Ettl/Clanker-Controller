'use strict';

// OpenAI-compatible self-hosted speech-to-text server backed by NVIDIA Parakeet (sherpa-onnx).
// Designed to run once on an Unraid/Docker box or home PC and serve all Clanker Controller devices
// (desktop, laptop, phone) over LAN or Tailscale with zero per-device model downloads.
//
// Endpoints:
//   GET  /health                  — Unauthenticated readiness/stats check for Docker & Clanker UI
//   GET  /v1/models               — OpenAI-compatible model list (Bearer auth when token is set)
//   POST /v1/audio/transcriptions — OpenAI-compatible multipart/form-data OR raw audio/wav upload

const crypto = require('node:crypto') as typeof import('node:crypto');
const fs = require('node:fs') as typeof import('node:fs');
const http = require('node:http') as typeof import('node:http');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');
const { execFile } = require('node:child_process') as typeof import('node:child_process');
const { promisify } = require('node:util') as typeof import('node:util');

const execFileAsync = promisify(execFile);

const DEFAULT_PORT = 8378;
const DEFAULT_HOST = '0.0.0.0';
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MiB (matches OpenAI / Groq Whisper limit)

interface MultipartPart {
  name: string;
  filename?: string;
  contentType?: string;
  data: Buffer;
}

interface VoiceServerOptions {
  host?: string;
  port?: number;
  modelId?: string;
  modelLabel?: string;
  token?: string;
  corsOrigin?: string;
  maxUploadBytes?: number;
  /** Async transcriber taking a 16 kHz mono s16le WAV buffer and returning transcript text. */
  transcribeWav: (wav: Buffer, opts: { model: string; language?: string; prompt?: string }) => Promise<string>;
  /** Optional readiness probe (defaults to true once server starts). */
  isReady?: () => boolean;
  /** Optional ffmpeg binary path used only when clients upload non-16kHz-WAV audio (e.g. phone WebM/M4A). */
  ffmpegPath?: string;
}

interface VoiceServerHandle {
  server: import('node:http').Server;
  host: string;
  port: number;
  baseUrl: string;
  close: () => Promise<void>;
}

/** Checks if a buffer is already a 16 kHz mono 16-bit PCM RIFF/WAVE file that Parakeet can decode directly in memory. */
function is16kMonoPcmWav(buf: Buffer): boolean {
  if (!Buffer.isBuffer(buf) || buf.length < 44) return false;
  if (buf.subarray(0, 4).toString('ascii') !== 'RIFF' || buf.subarray(8, 12).toString('ascii') !== 'WAVE') return false;
  const fmt = buf.indexOf('fmt ');
  const data = buf.indexOf('data');
  if (fmt < 0 || data < 0 || fmt + 24 > buf.length) return false;
  const audioFormat = buf.readUInt16LE(fmt + 8);
  const channels = buf.readUInt16LE(fmt + 10);
  const sampleRate = buf.readUInt32LE(fmt + 12);
  const bitsPerSample = buf.readUInt16LE(fmt + 22);
  return audioFormat === 1 && channels === 1 && sampleRate === 16000 && bitsPerSample === 16;
}

/** Converts arbitrary audio (WebM/Opus, M4A, MP3, OGG, 48kHz WAV) to 16 kHz mono s16le WAV via ffmpeg. */
async function convertTo16kMonoWav(input: Buffer, extHint = '.audio', ffmpegPath = 'ffmpeg'): Promise<Buffer> {
  const safeExt = /^[a-z0-9.]{1,10}$/i.test(extHint) ? (extHint.startsWith('.') ? extHint : `.${extHint}`) : '.audio';
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'clanker-voice-srv-'));
  const inFile = path.join(tmpDir, `in${safeExt}`);
  const outFile = path.join(tmpDir, 'out.wav');
  try {
    await fs.promises.writeFile(inFile, input);
    await execFileAsync(ffmpegPath, [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-i', inFile,
      '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-f', 'wav',
      outFile,
    ], { timeout: 60_000, windowsHide: true });
    return await fs.promises.readFile(outFile);
  } finally {
    await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Constant-time Bearer token verification. */
function verifyBearerToken(authHeader: string | undefined, expectedToken: string): boolean {
  if (!expectedToken) return true;
  const raw = String(authHeader || '').trim();
  const match = /^Bearer\s+(.+)$/i.exec(raw);
  if (!match) return false;
  const provided = Buffer.from(match[1].trim(), 'utf8');
  const expected = Buffer.from(expectedToken, 'utf8');
  if (provided.length !== expected.length) return false;
  return crypto.timingSafeEqual(provided, expected);
}

/** Minimal zero-dependency RFC 7578 multipart/form-data parser for audio upload requests. */
function parseMultipartFormData(body: Buffer, contentType: string): MultipartPart[] {
  const boundaryMatch = /boundary=(?:"([^"]+)"|([^\s;]+))/i.exec(contentType);
  if (!boundaryMatch) throw new Error('Missing multipart boundary.');
  const boundary = boundaryMatch[1] || boundaryMatch[2];
  const delim = Buffer.from(`--${boundary}`, 'latin1');
  const headerSep = Buffer.from('\r\n\r\n', 'latin1');
  const parts: MultipartPart[] = [];

  let pos = body.indexOf(delim);
  while (pos >= 0) {
    pos += delim.length;
    // Closing delimiter `--boundary--`
    if (body.subarray(pos, pos + 2).toString('latin1') === '--') break;
    if (body.subarray(pos, pos + 2).toString('latin1') === '\r\n') pos += 2;

    const next = body.indexOf(delim, pos);
    if (next < 0) break;

    const headerEnd = body.indexOf(headerSep, pos);
    if (headerEnd < 0 || headerEnd > next) {
      pos = next;
      continue;
    }

    const headerBlock = body.subarray(pos, headerEnd).toString('utf8');
    let dataEnd = next;
    if (dataEnd >= 2 && body[dataEnd - 2] === 13 && body[dataEnd - 1] === 10) dataEnd -= 2;
    const data = body.subarray(headerEnd + 4, dataEnd);

    let name = '';
    let filename: string | undefined;
    let partContentType: string | undefined;
    for (const line of headerBlock.split(/\r?\n/)) {
      const disp = /^content-disposition:\s*(.+)$/i.exec(line);
      if (disp) {
        const nameMatch = /\bname="([^"]+)"/i.exec(disp[1]);
        if (nameMatch) name = nameMatch[1];
        const fileMatch = /\bfilename="([^"]*)"/i.exec(disp[1]);
        if (fileMatch) filename = fileMatch[1];
      }
      const ct = /^content-type:\s*(.+)$/i.exec(line);
      if (ct) partContentType = ct[1].trim();
    }

    if (name) parts.push({ name, filename, contentType: partContentType, data });
    pos = next;
  }

  return parts;
}

function readRequestBody(req: import('node:http').IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let done = false;
    const fail = (err: Error & { status?: number }) => {
      if (done) return;
      done = true;
      reject(err);
    };
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      total += chunk.length;
      if (total > maxBytes) {
        const err = Object.assign(new Error(`Audio upload exceeds ${(maxBytes / (1024 * 1024)).toFixed(0)} MiB limit.`), { status: 413 });
        fail(err);
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks, total));
    });
    req.on('error', (err) => fail(err));
  });
}

function sendJson(
  res: import('node:http').ServerResponse,
  status: number,
  payload: Record<string, unknown>,
  corsOrigin = '',
): void {
  const body = JSON.stringify(payload);
  const headers: Record<string, string | number> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  };
  if (corsOrigin) {
    headers['Access-Control-Allow-Origin'] = corsOrigin;
    headers['Access-Control-Allow-Headers'] = 'Authorization, Content-Type';
    headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
  }
  res.writeHead(status, headers);
  res.end(body);
}

/** Starts an OpenAI-compatible self-hosted Parakeet voice transcription HTTP server. */
function createVoiceServer(opts: VoiceServerOptions): Promise<VoiceServerHandle> {
  const host = opts.host || DEFAULT_HOST;
  const port = Number.isFinite(opts.port) ? Number(opts.port) : DEFAULT_PORT;
  const modelId = String(opts.modelId || 'parakeet-tdt-0.6b-v3').trim();
  const modelLabel = String(opts.modelLabel || 'NVIDIA Parakeet v3').trim();
  const token = String(opts.token || '').trim();
  const corsOrigin = String(opts.corsOrigin || '').trim();
  const maxUploadBytes = opts.maxUploadBytes || MAX_UPLOAD_BYTES;
  const ffmpegPath = opts.ffmpegPath || 'ffmpeg';
  const startedAt = Date.now();
  let totalRequests = 0;

  const server = http.createServer(async (req, res) => {
    const method = String(req.method || 'GET').toUpperCase();
    const pathname = new URL(req.url || '/', 'http://localhost').pathname.replace(/\/+$/, '') || '/';

    if (method === 'OPTIONS' && corsOrigin) {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': corsOrigin,
        'Access-Control-Allow-Headers': 'Authorization, Content-Type',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      });
      res.end();
      return;
    }

    // Unauthenticated liveness & capability probe for Docker/Unraid healthchecks and Clanker Settings UI.
    if (method === 'GET' && (pathname === '/health' || pathname === '/v1/health')) {
      const ready = opts.isReady ? Boolean(opts.isReady()) : true;
      sendJson(res, ready ? 200 : 503, {
        ok: ready,
        service: 'clanker-voice-server',
        engine: 'parakeet',
        model: modelId,
        label: modelLabel,
        authRequired: Boolean(token),
        ready,
        uptimeSec: Math.round((Date.now() - startedAt) / 1000),
        requests: totalRequests,
      }, corsOrigin);
      return;
    }

    if (!verifyBearerToken(req.headers.authorization, token)) {
      sendJson(res, 401, { error: { message: 'Invalid or missing Bearer token.', type: 'authentication_error' } }, corsOrigin);
      return;
    }

    if (method === 'GET' && (pathname === '/v1/models' || pathname === '/models')) {
      const created = Math.floor(startedAt / 1000);
      sendJson(res, 200, {
        object: 'list',
        data: [
          {
            id: modelId,
            object: 'model',
            created,
            owned_by: 'clanker-parakeet',
          },
        ],
      }, corsOrigin);
      return;
    }

    if (method === 'POST' && (pathname === '/v1/audio/transcriptions' || pathname === '/audio/transcriptions')) {
      try {
        const contentType = String(req.headers['content-type'] || '');
        const rawBody = await readRequestBody(req, maxUploadBytes);
        let audioBuffer: Buffer | null = null;
        let filename = 'audio.wav';
        let requestedModel = modelId;
        let responseFormat = 'json';
        let language = '';
        let prompt = '';

        if (/multipart\/form-data/i.test(contentType)) {
          const parts = parseMultipartFormData(rawBody, contentType);
          for (const part of parts) {
            if (part.name === 'file') {
              audioBuffer = part.data;
              if (part.filename) filename = part.filename;
            } else if (part.name === 'model') {
              const v = part.data.toString('utf8').trim();
              if (v) requestedModel = v;
            } else if (part.name === 'response_format') {
              const v = part.data.toString('utf8').trim().toLowerCase();
              if (v) responseFormat = v;
            } else if (part.name === 'language') {
              language = part.data.toString('utf8').trim();
            } else if (part.name === 'prompt') {
              prompt = part.data.toString('utf8').trim();
            }
          }
        } else if (/^audio\/|^application\/octet-stream/i.test(contentType)) {
          audioBuffer = rawBody;
        } else {
          sendJson(res, 400, { error: { message: 'Expected multipart/form-data (with field "file") or raw audio/wav body.', type: 'invalid_request_error' } }, corsOrigin);
          return;
        }

        if (!audioBuffer || audioBuffer.length === 0) {
          sendJson(res, 400, { error: { message: 'Missing audio file payload.', type: 'invalid_request_error' } }, corsOrigin);
          return;
        }

        const wav = is16kMonoPcmWav(audioBuffer)
          ? audioBuffer
          : await convertTo16kMonoWav(audioBuffer, path.extname(filename) || '.audio', ffmpegPath);

        totalRequests += 1;
        const text = String(await opts.transcribeWav(wav, { model: requestedModel, language, prompt }) || '').trim();

        if (responseFormat === 'text') {
          const headers: Record<string, string | number> = {
            'Content-Type': 'text/plain; charset=utf-8',
            'Content-Length': Buffer.byteLength(text),
            'Cache-Control': 'no-store',
          };
          if (corsOrigin) headers['Access-Control-Allow-Origin'] = corsOrigin;
          res.writeHead(200, headers);
          res.end(text);
          return;
        }

        if (responseFormat === 'verbose_json') {
          sendJson(res, 200, {
            task: 'transcribe',
            language: language || 'auto',
            text,
            segments: [],
          }, corsOrigin);
          return;
        }

        sendJson(res, 200, { text }, corsOrigin);
      } catch (err: any) {
        const status = Number(err?.status) || 500;
        sendJson(res, status, {
          error: {
            message: err?.message || 'Transcription failed.',
            type: status === 413 ? 'invalid_request_error' : 'server_error',
          },
        }, corsOrigin);
      }
      return;
    }

    sendJson(res, 404, { error: { message: `Not found: ${method} ${pathname}`, type: 'invalid_request_error' } }, corsOrigin);
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      const addr = server.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : port;
      const displayHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
      resolve({
        server,
        host,
        port: boundPort,
        baseUrl: `http://${displayHost}:${boundPort}/v1`,
        close: () => new Promise<void>((resClose) => server.close(() => resClose())),
      });
    });
  });
}

module.exports = {
  DEFAULT_PORT,
  DEFAULT_HOST,
  MAX_UPLOAD_BYTES,
  is16kMonoPcmWav,
  parseMultipartFormData,
  verifyBearerToken,
  createVoiceServer,
};
