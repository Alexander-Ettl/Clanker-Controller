'use strict';

const fs = require('node:fs') as typeof import('node:fs');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');
const { fork } = require('node:child_process') as typeof import('node:child_process');
const { extensionRoot } = require('./paths.ts') as { extensionRoot: () => string };

type Model = { addon: string; vad: string; modelDir: string };
type Job = { resolve: (text: string) => void; reject: (error: Error) => void; done: () => void };

/** The loaded model is let go after this time without a recording. */
const IDLE_MS = 3 * 60_000;
const TIMEOUT_MS = 5 * 60_000;

function workerFile(): string {
  const root = extensionRoot();
  const places = [['lib', 'parakeet-worker.js'], ['out', 'lib', 'parakeet-worker.js'], ['lib', 'parakeet-worker.ts']].map((parts) => path.join(root, ...parts));
  return places.find((file) => fs.existsSync(file)) || places[2];
}

/** Keeps one Parakeet model loaded in a helper process, from the first recording until nobody has dictated for a while. */
class Parakeet {
  forkImpl: typeof fork;
  idleMs: number;
  child: ReturnType<typeof fork> | null = null;
  key = '';
  jobs: Map<number, Job> = new Map();
  lastId = 0;
  idleTimer: ReturnType<typeof setTimeout> | null = null;

  constructor({ forkImpl = fork, idleMs = IDLE_MS }: { forkImpl?: typeof fork; idleMs?: number } = {}) {
    this.forkImpl = forkImpl;
    this.idleMs = idleMs;
  }

  /** Starts loading, so that the model is ready by the time somebody has said something. */
  warm(model: Model): ReturnType<typeof fork> {
    this.rest();
    if (this.child && this.key === model.modelDir) return this.child;
    this.stop();
    const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
    delete env.NODE_OPTIONS;
    const child = this.forkImpl(workerFile(), [], { cwd: model.modelDir, env, execArgv: [], serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true } as import('node:child_process').ForkOptions);
    this.child = child;
    this.key = model.modelDir;
    child.on('message', ({ id, text, error }: any) => {
      const job = this.jobs.get(id);
      if (!job) return;
      job.done();
      if (error) job.reject(new Error(error));
      else job.resolve(text);
    });
    const ended = (reason: string) => { if (this.child === child) this.end(new Error(reason)); };
    child.on('error', (error) => ended(`Parakeet could not start: ${error.message}`));
    child.on('exit', () => ended('Parakeet stopped unexpectedly. The computer may be short of memory.'));
    child.send({ load: { addon: model.addon, vad: path.relative(model.modelDir, model.vad), threads: Math.max(1, Math.min(4, os.cpus()?.length || 2)) } }, () => {});
    this.hold();
    return child;
  }

  transcribe(model: Model, wav: Buffer, signal?: AbortSignal): Promise<string> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    const child = this.warm(model);
    const id = ++this.lastId;
    return new Promise((resolve, reject) => {
      const cancel = () => {
        child.send({ cancel: id }, () => {});
        job.done();
        reject(signal!.reason);
      };
      const timer = setTimeout(() => this.end(new Error('Parakeet took too long for this recording.')), TIMEOUT_MS);
      const job: Job = {
        resolve, reject,
        done: () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', cancel);
          this.jobs.delete(id);
          this.rest();
          this.hold();
        },
      };
      this.jobs.set(id, job);
      signal?.addEventListener('abort', cancel, { once: true });
      this.hold();
      child.send({ id, wav }, () => {});
    });
  }

  /** A script that is done may end although the model is still loaded. */
  hold(): void {
    const change = this.jobs.size ? 'ref' : 'unref';
    this.child?.[change]?.();
    (this.child?.channel as any)?.[change]?.();
  }

  rest(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.idleMs <= 0) {
      this.idleTimer = null;
      return;
    }
    this.idleTimer = setTimeout(() => { if (!this.jobs.size) this.stop(); }, this.idleMs);
    this.idleTimer.unref?.();
  }

  end(error: Error): void {
    const child = this.child;
    this.child = null;
    for (const job of [...this.jobs.values()]) { job.done(); job.reject(error); }
    if (this.idleTimer) clearTimeout(this.idleTimer);
    child?.kill();
  }

  stop(): void { this.end(new Error('Parakeet was stopped.')); }
}

module.exports = { Parakeet };
