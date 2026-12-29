// Saves what the 3D viewer's timeline exports. The webview renders each frame at its exact time and posts it here; this
// side owns the save dialog, the disk and ffmpeg. One instance serves one webview (a chat window or a CAD Stage panel).

const fs: typeof import('node:fs') = require('node:fs');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const childProcess: typeof import('node:child_process') = require('node:child_process');

type Post = (message: Record<string, unknown>) => unknown;
interface Job {
  format: string;
  target: string;
  /** Written first and renamed when complete, so a cancelled export never leaves half a file. */
  partial: string;
  frames: number;
  written: number;
  child: import('node:child_process').ChildProcess | null;
  closed: Promise<number | null> | null;
  stderr: string;
}
interface ExporterDeps {
  vscode: any;
  post: Post;
  ffmpeg?: string;
  spawn?: typeof import('node:child_process').spawn;
}

const FORMATS: Record<string, { ext: string; label: string }> = {
  mp4: { ext: 'mp4', label: 'MP4 video' }, webm: { ext: 'webm', label: 'WebM video' }, gif: { ext: 'gif', label: 'GIF' },
  png: { ext: '', label: 'PNG frames' }, glb: { ext: 'glb', label: 'Animated GLB' }, json: { ext: 'json', label: 'Motion' },
  stl: { ext: 'stl', label: 'STL mesh' }, '3mf': { ext: '3mf', label: '3MF print project' },
  step: { ext: 'step', label: 'STEP CAD' }, svg: { ext: 'svg', label: '1:1 SVG template' },
};
const VIDEO = new Set(['mp4', 'webm', 'gif']);
const MAX_FRAMES = 7200;

/** Encoder settings shared by the viewer and `clanker-preview animate`. */
function codecArgs(format: string): string[] {
  if (format === 'mp4') return ['-vf', 'scale=out_color_matrix=bt709:out_range=tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-movflags', '+faststart'];
  if (format === 'webm') return ['-c:v', 'libvpx-vp9', '-crf', '24', '-b:v', '0', '-row-mt', '1'];
  return ['-vf', 'split[a][b];[a]palettegen[p];[b][p]paletteuse'];
}

const safeName = (name: unknown): string => String(name || 'motion').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^\.+/, '').trim().slice(0, 120) || 'motion';

function createMotionExporter({ vscode, post, ffmpeg = 'ffmpeg', spawn = childProcess.spawn }: ExporterDeps) {
  const jobs = new Map<string, Job>(), saved = new Map<string, string>();
  let lastDir = '';

  const hasFfmpeg = () => new Promise<boolean>((resolve) => {
    try {
      const child = spawn(ffmpeg, ['-version'], { stdio: 'ignore', windowsHide: true });
      child.once('error', () => resolve(false));
      child.once('exit', (code) => resolve(code === 0));
    } catch { resolve(false); }
  });

  const discard = (id: string) => {
    const job = jobs.get(id);
    if (!job) return;
    jobs.delete(id);
    if (job.child) { try { job.child.stdin?.destroy(); job.child.kill(); } catch { /* already gone */ } }
    // Only this export's own partial output; the user's earlier file at `target` is untouched until the rename.
    void Promise.resolve(job.closed).then(() => fs.promises.rm(job.partial, { recursive: true, force: true })).catch(() => {});
  };

  async function open(id: string, msg: any): Promise<Record<string, unknown>> {
    const format = String(msg.format || ''), kind = FORMATS[format];
    if (!kind) throw new Error('Unknown export format.');
    const video = VIDEO.has(format), frames = Number(msg.frames) || 1, fps = Number(msg.fps) || 30;
    if (frames < 1 || frames > MAX_FRAMES) throw new Error(`Up to ${MAX_FRAMES} frames can be exported at once.`);
    if (video && !(await hasFfmpeg())) throw new Error('Video needs ffmpeg, which is not installed. Animated GLB and PNG frames work without it.');
    const source = typeof msg.path === 'string' && path.isAbsolute(msg.path) && fs.existsSync(path.dirname(msg.path)) ? path.dirname(msg.path) : '';
    const copySource = Boolean(msg.copySource) && typeof msg.path === 'string' && path.isAbsolute(msg.path) && fs.existsSync(msg.path);
    const base = safeName(msg.name), file = kind.ext ? `${base}.${format === 'json' ? 'clanker-motion.json' : kind.ext}` : `${base} frames`;
    const picked = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(path.join(lastDir || source || os.homedir(), file)), saveLabel: 'Export', title: `Export ${kind.label}`,
      ...(kind.ext ? { filters: { [kind.label]: [kind.ext] } } : {}),
    });
    if (!picked?.fsPath) return { cancelled: true };
    const target: string = kind.ext && !path.extname(picked.fsPath) ? `${picked.fsPath}.${kind.ext}` : picked.fsPath;
    lastDir = path.dirname(target);
    if (copySource) {
      await fs.promises.copyFile(msg.path, target);
      saved.set(id, target);
      return { done: true, path: target, name: path.basename(target) };
    }
    // Keep the extension last: ffmpeg picks its container from it.
    const partial = path.join(path.dirname(target), `.${process.pid}-${Date.now()}-${path.basename(target)}`);
    const job: Job = { format, target, partial, frames, written: 0, child: null, closed: null, stderr: '' };
    if (format === 'png') {
      if (fs.existsSync(target)) throw new Error(`"${path.basename(target)}" already exists. Pick a new folder name for the frames.`);
      await fs.promises.mkdir(partial);
    } else if (video) {
      const child = spawn(ffmpeg, ['-y', '-v', 'error', '-f', 'image2pipe', '-framerate', String(fps), '-c:v', format === 'gif' ? 'png' : 'mjpeg', '-i', 'pipe:0', ...codecArgs(format), partial], { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
      job.child = child;
      child.stderr?.on('data', (d: Buffer) => { job.stderr = (job.stderr + d).slice(-2000); });
      child.stdin?.on('error', () => { /* reported through the exit code */ });
      job.closed = new Promise((resolve) => { child.once('error', () => resolve(-1)); child.once('close', (code) => resolve(code)); });
    }
    jobs.set(id, job);
    return { ready: true };
  }

  async function frame(id: string, msg: any): Promise<Record<string, unknown>> {
    const job = jobs.get(id);
    if (!job) throw new Error('This export is no longer running.');
    const data = msg.data instanceof ArrayBuffer ? Buffer.from(msg.data) : ArrayBuffer.isView(msg.data) ? Buffer.from(msg.data.buffer, msg.data.byteOffset, msg.data.byteLength) : null;
    if (!data?.length) throw new Error('A frame arrived empty.');
    if (job.written >= job.frames) throw new Error('More frames arrived than announced.');
    if (job.child) {
      if (job.child.exitCode !== null) throw new Error(`ffmpeg stopped: ${job.stderr.trim().split('\n').at(-1) || 'unknown error'}`);
      const pipe = job.child.stdin!;
      if (!pipe.write(data)) await Promise.race([new Promise((resolve) => pipe.once('drain', resolve)), job.closed]);
    } else if (job.format === 'png') await fs.promises.writeFile(path.join(job.partial, `frame-${String(job.written + 1).padStart(5, '0')}.png`), data);
    else await fs.promises.writeFile(job.partial, data);
    job.written += 1;
    return { written: job.written };
  }

  async function end(id: string): Promise<Record<string, unknown>> {
    const job = jobs.get(id);
    if (!job) throw new Error('This export is no longer running.');
    if (job.child) {
      job.child.stdin!.end();
      const code = await job.closed;
      if (code !== 0) throw new Error(`ffmpeg could not write the video: ${job.stderr.trim().split('\n').at(-1) || `exit ${code}`}`);
    }
    await fs.promises.rename(job.partial, job.target);
    jobs.delete(id);
    saved.set(id, job.target);
    return { done: true, path: job.target, name: path.basename(job.target) };
  }

  return {
    /** True when the message was an export message and is taken care of. */
    handleWebviewMessage(msg: any): boolean {
      if (msg?.type !== 'motionExport' || typeof msg.requestId !== 'string') return false;
      const id: string = msg.requestId, reply = (data: Record<string, unknown>) => post({ type: 'motionExport', requestId: id, ...data });
      if (msg.step === 'cancel') { discard(id); return true; }
      if (msg.step === 'reveal') {
        // Only what this webview exported itself, never a path it names.
        const target = saved.get(id);
        if (target) void Promise.resolve(vscode.commands?.executeCommand('revealFileInOS', vscode.Uri.file(target))).catch(() => {});
        return true;
      }
      const step = msg.step === 'open' ? open(id, msg) : msg.step === 'frame' ? frame(id, msg) : msg.step === 'end' ? end(id) : null;
      void step?.then(reply, (error: Error) => { discard(id); reply({ error: error?.message || 'The export failed.' }); });
      return true;
    },
    dispose() { for (const id of [...jobs.keys()]) discard(id); },
  };
}

module.exports = { createMotionExporter, codecArgs, safeName, MAX_FRAMES };
