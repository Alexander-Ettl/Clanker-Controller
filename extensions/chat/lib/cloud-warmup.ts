'use strict';

// Clanker once offered to keep a Codex sign-in in the user's Google Cloud project and open usage windows from there. A provider
// sign-in belongs on the computer it was made on (docs/plans/multi-machine.md), so nothing here creates or renews that any more.
// What is left finds a warm-up that still exists, pauses it, and removes it together with the stored sign-in.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { run } = require('./loop-exec.ts');

const ID = 'clanker-warmup';
const REGION = 'us-central1';

function findGcloud(env = process.env) {
  const dirs = [...(env.PATH || env.Path || '').split(path.delimiter),
    path.join(env.LOCALAPPDATA || '', 'Google', 'Cloud SDK', 'google-cloud-sdk', 'bin'),
    path.join(env['ProgramFiles(x86)'] || '', 'Google', 'Cloud SDK', 'google-cloud-sdk', 'bin'),
    // Linux and macOS: the SDK's tarball installer, the apt package and snap, which a desktop-launched IDE may not have on PATH.
    ...(process.platform === 'win32' ? [] : [path.join(os.homedir(), 'google-cloud-sdk', 'bin'), '/usr/lib/google-cloud-sdk/bin', '/snap/bin', '/usr/local/bin'])];
  return dirs.map(d => path.join(d.replace(/^"|"$/g, ''), process.platform === 'win32' ? 'gcloud.cmd' : 'gcloud')).find(f => fs.existsSync(f)) || '';
}

/** The JSON objects of one bucket. Value and generation come from the same response, so a change in between cannot be missed. */
function bucketStore(bucket, getToken, fetchImpl = fetch) {
  const send = async (url, options: Record<string, any> = {}) => {
    const r = await fetchImpl(url, { ...options, headers: { Authorization: `Bearer ${await getToken()}`, ...options.headers }, signal: AbortSignal.timeout(20000) });
    if (!r.ok && r.status !== 404) { const e: any = Error(`Google request failed (${r.status})`); e.status = r.status; throw e; }
    return r;
  };
  return {
    async get(name): Promise<{ value: any; generation: string }> {
      const r = await send(`https://storage.googleapis.com/${encodeURIComponent(bucket)}/${name.split('/').map(encodeURIComponent).join('/')}`);
      return r.status === 404 ? { value: null, generation: '0' } : { value: await r.json(), generation: r.headers.get('x-goog-generation') };
    },
    async put(name, value, generation) {
      const query = new URLSearchParams({ uploadType: 'media', name, ifGenerationMatch: generation });
      const r = await send(`https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(bucket)}/o?${query}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
      if (r.status === 404) throw Error('The storage of the cloud warm-up is gone.');
    },
  };
}

class CloudWarmup {
  declare context: any;
  declare vscode: any;
  declare onChange: () => void;
  declare execute: any;
  declare fetchImpl: any;
  declare saved: Record<string, any>;
  declare status: string;
  declare states: Record<string, any>;
  declare busy: boolean;
  declare token: any;
  declare timer: any;
  declare startup: any;

  constructor({ context, vscode, onChange = () => {}, execute = run, fetchImpl = fetch }: Record<string, any>) {
    Object.assign(this, { context, vscode, onChange, execute, fetchImpl });
    this.saved = context.globalState.get('cloudWarmup', {});
    this.status = 'Refresh to see what it is doing.';
    this.states = this.saved.states || {}; this.busy = false; this.token = null;
  }
  /** Null unless something of it may still exist in Google Cloud. */
  snapshot() {
    if (!this.saved.provisioned && !this.saved.deployed) return null;
    return { enabled: this.saved.enabled === true, deployed: Boolean(this.saved.deployed), project: this.saved.project || '', expiresAt: this.saved.expiresAt, status: this.status, busy: this.busy };
  }
  owns(agent) { return Boolean(this.saved.deployed && this.saved.enabled && this.saved.providers?.[agent] && Date.now() < this.saved.expiresAt); }
  coolingDown(agent) { return this.states[agent]?.next > Date.now(); }
  async save(patch) { this.saved = { ...this.saved, ...patch }; await this.context.globalState.update('cloudWarmup', this.saved); this.onChange(); }
  start() {
    if (!this.snapshot()) return;
    this.timer = setInterval(() => { if (this.saved.deployed && !this.busy) void this.handle({ action: 'refresh', silent: true }); }, 15 * 60000);
    this.timer.unref?.();
    if (this.saved.deployed) this.startup = setTimeout(() => void this.handle({ action: 'refresh', silent: true }), 20000);
    if (!this.saved.told) void this.tell();
  }
  /** Said once. Stopping something that runs in the user's own project stays the user's decision. */
  async tell() {
    await this.save({ told: true });
    const remove = 'Remove it now';
    const pick = await this.vscode.window.showWarningMessage('Your cloud warm-up keeps a provider sign-in in your Google Cloud project. Clanker no longer offers this, because a sign-in should stay on the computer it was made on. You can remove it here or later in Settings > Usage & Limits.', remove, 'Later');
    if (pick === remove) await this.handle({ action: 'remove' });
  }
  dispose() { clearInterval(this.timer); clearTimeout(this.startup); }
  async gcloud(args, { timeoutMs = 60000 }: Record<string, any> = {}) {
    const file = findGcloud();
    if (!file) throw Error('Install the Google Cloud CLI, then try again: https://cloud.google.com/sdk/docs/install');
    if (this.saved.account) args = [...args, `--account=${this.saved.account}`];
    let result;
    if (process.platform === 'win32') {
      // Pass argument data over stdin, never interpolate paths or values into PowerShell code.
      result = await this.execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '$r = [Console]::In.ReadToEnd() | ConvertFrom-Json; $a = @($r.args); & $r.file @a; exit $LASTEXITCODE'], {
        cwd: os.tmpdir(), timeoutMs, input: JSON.stringify({ file, args }), maxBytes: 2 * 1024 * 1024 });
    } else result = await this.execute(file, args, { cwd: os.tmpdir(), timeoutMs, maxBytes: 2 * 1024 * 1024 });
    if (result.code !== 0) {
      const detail = String(result.stderr || '').replace(/ya29\.[\w.-]+|sk-ant-[\w-]+/g, '[redacted]').slice(-1200);
      const error: any = Error(`Google Cloud command failed. ${detail || 'Check project permissions, billing, and Google Cloud CLI sign-in.'}`);
      error.notFound = /NOT_FOUND|not found|does not exist/i.test(detail); throw error;
    }
    return result.output.trim();
  }
  async accessToken() {
    if (!this.token || this.token.until < Date.now()) this.token = { value: await this.gcloud(['auth', 'print-access-token', '--quiet']), until: Date.now() + 45 * 60000 };
    return this.token.value;
  }
  store() { return bucketStore(this.saved.bucket, () => this.accessToken(), this.fetchImpl); }
  /** The switch the job in the cloud reads before every prompt. Without its file it sends nothing. */
  async stopPrompts() {
    if (!this.saved.bucket) return;
    const { value, generation } = await this.store().get('config.json');
    if (value?.enabled) await this.store().put('config.json', { ...value, enabled: false, revision: crypto.randomUUID() }, generation);
  }
  async refresh() {
    if (!this.saved.deployed) return;
    // The cloud's own state counts: another computer may have paused or removed it.
    const cfg = (await this.store().get('config.json')).value;
    if (!cfg) { await this.save({ enabled: false }); this.status = 'Its settings are gone from the cloud, so it sends nothing. Remove the rest.'; return; }
    for (const agent of Object.keys(cfg.providers || {})) this.states[agent] = (await this.store().get(`state/${agent}.json`)).value || {};
    await this.save({ enabled: Boolean(cfg.enabled), expiresAt: cfg.expiresAt, providers: cfg.providers, states: this.states });
    this.status = !cfg.enabled ? 'Paused. It sends nothing, but the stored sign-in is still there.'
      : cfg.expiresAt < Date.now() ? 'Expired. It sends nothing, but the stored sign-in is still there.' : 'Running.';
  }
  async pause() {
    // The switch comes first: a stopped timer alone cannot cancel a run that is already waiting.
    await this.stopPrompts();
    await this.save({ enabled: false });
    if (this.saved.deployed) {
      try { await this.gcloud(['scheduler', 'jobs', 'pause', ID, `--location=${REGION}`, `--project=${this.saved.project}`, '--quiet']); }
      catch { throw Error('It sends nothing any more, but its Google timer could not be paused. Pause or remove the timer in the Google console. A prompt that already started may still finish.'); }
    }
    this.status = 'Paused. It sends nothing, but the stored sign-in is still there.';
  }
  async remove() {
    await this.stopPrompts();
    const p = this.saved.project, bucket = this.saved.bucket;
    const cmd = args => this.gcloud([...args, `--project=${p}`, '--quiet'], { timeoutMs: 180000 });
    // Deletion failures are reported and retain the resource names so cleanup can be retried.
    const failures = [];
    for (const args of [
      ['scheduler', 'jobs', 'delete', ID, `--location=${REGION}`],
      ['run', 'jobs', 'delete', ID, `--region=${REGION}`],
      ...[bucket, this.saved.buildBucket].filter(Boolean).map(name => ['storage', 'rm', '--recursive', `gs://${name}`]),
      ['artifacts', 'repositories', 'delete', ID, `--location=${REGION}`],
      ...[this.saved.scheduler, this.saved.runner, this.saved.builder].filter(Boolean).map(account => ['iam', 'service-accounts', 'delete', account]),
    ]) { try { await cmd(args); } catch (e) { if (!e.notFound) failures.push(args[0]); } }
    if (failures.length) { await this.save({ enabled: false }); throw Error(`It sends nothing any more, but some parts could not be removed (${failures.join(', ')}). Try again, or delete them in the Google console.`); }
    this.states = {}; await this.save({ enabled: false, deployed: false, provisioned: false, auth: {}, providers: {}, states: {}, project: null, account: null, bucket: null, buildBucket: null, expiresAt: null });
    void this.vscode.window.showInformationMessage('The cloud warm-up and its stored sign-in are removed. Google may keep its own audit and build history.');
  }
  async handle(message) {
    if (this.busy || !this.snapshot()) return;
    this.busy = true; this.onChange();
    try {
      switch (message.action) {
        case 'pause': await this.pause(); break;
        case 'refresh': await this.refresh(); break;
        case 'remove': await this.remove(); break;
        case 'console': await this.vscode.env.openExternal(this.vscode.Uri.parse(`https://console.cloud.google.com/run/jobs?project=${this.saved.project}`)); break;
        default: throw Error('Unknown cloud warmup action.');
      }
    } catch (error) { this.status = error.message; if (!message.silent) void this.vscode.window.showErrorMessage(`Cloud warmup: ${error.message}`); }
    finally { this.busy = false; this.onChange(); }
  }
}

module.exports = { CloudWarmup, bucketStore, findGcloud };
