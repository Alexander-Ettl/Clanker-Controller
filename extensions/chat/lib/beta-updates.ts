'use strict';

// Betas are only on GitHub: the stores take no version like 0.8.0-beta.1 (docs/publishing.md). An editor does not update an
// extension that came from a file, so Clanker does it: it looks for a newer release, checks the file and hands it to the editor.
// The release that follows the betas comes the same way, also after the switch was turned off again.

const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { VERSION_RE, isBeta, compareVersions } = require('./release-version.ts') as { VERSION_RE: RegExp; isBeta: (version: string) => boolean; compareVersions: (a: string, b: string) => number };

type Json = Record<string, any>;
interface Update { version: string; file: string; url: string; sha256: string; size: number }
interface Saved { checkedAt?: number; installed?: string }
interface Options {
  current: string;
  /** Remembers across windows when somebody last looked and what was installed. */
  file: string;
  dir: string;
  platform?: string;
  enabled: () => boolean;
  /** Why this copy never updates itself; empty when it may. */
  blocked?: () => string;
  releases: () => Promise<Json[]>;
  download: (url: string, options: { destFile: string; maxBytes: number }) => Promise<{ sha256: string }>;
  install: (file: string) => Promise<void>;
  onInstalled?: (version: string) => void;
  onChange?: () => void;
  now?: () => number;
}

const RELEASES_URL = 'https://api.github.com/repos/Alexander-Ettl/Clanker-Controller/releases?per_page=30';
const DOWNLOADS = 'https://github.com/Alexander-Ettl/Clanker-Controller/releases/download/';
const CHECK_EVERY_MS = 4 * 60 * 60_000;
const MAX_BYTES = 200 * 1024 * 1024;

/** The newest release above `current` that has a file for this computer. Without `betas`, only finished ones count. */
function pickUpdate(releases: Json[], { current, betas, platform }: { current: string; betas: boolean; platform: string }): Update | null {
  let best: Update | null = null;
  for (const release of Array.isArray(releases) ? releases : []) {
    const version = String(release?.tag_name || '').replace(/^v/, '');
    if (release?.draft || !VERSION_RE.test(version) || (!betas && (release.prerelease || isBeta(version)))) continue;
    if (compareVersions(version, best?.version || current) <= 0) continue;
    const named = (file: string): Json | undefined => (release.assets || []).find((asset: Json) => asset?.name === file && asset.state !== 'starter');
    const asset = named(`ai-chat-panel-${version}-${platform}.vsix`) || named(`ai-chat-panel-${version}.vsix`);
    const sha256 = /^sha256:([0-9a-f]{64})$/.exec(String(asset?.digest || ''))?.[1];
    // A release that is still being uploaded has no file yet: the next look finds it.
    if (!asset || !sha256 || !String(asset.browser_download_url).startsWith(DOWNLOADS)) continue;
    best = { version, file: asset.name, url: asset.browser_download_url, sha256, size: Number(asset.size) || 0 };
  }
  return best;
}

class BetaUpdates {
  private readonly o: Required<Options>;
  private running: Promise<void> | null = null;
  private state: 'idle' | 'checking' | 'installing' | 'error' = 'idle';
  private next = '';
  private error = '';

  constructor(options: Options) {
    this.o = { platform: `${process.platform}-${process.arch}`, blocked: () => '', onInstalled: () => {}, onChange: () => {}, now: Date.now, ...options };
  }

  private saved(): Saved { try { return JSON.parse(fs.readFileSync(this.o.file, 'utf8')) || {}; } catch { return {}; } }
  private save(change: Saved): void {
    fs.mkdirSync(path.dirname(this.o.file), { recursive: true });
    fs.writeFileSync(this.o.file, JSON.stringify({ ...this.saved(), ...change }));
  }
  private set(state: typeof this.state, change: { next?: string; error?: string } = {}): void {
    this.state = state;
    this.next = change.next ?? '';
    this.error = change.error ?? '';
    this.o.onChange();
  }

  /** The editor updates what came from the store. A copy that came from a file has nobody else, also with the switch off. */
  private follows(installed = ''): boolean { return this.o.enabled() || isBeta(this.o.current) || installed === this.o.current; }

  /** What Settings shows. `ready`: installed, and used after the window is reloaded. */
  view(): { on: boolean; follows: boolean; version: string; state: string; next: string; error: string; blocked: string; checkedAt: number } {
    const { installed = '', checkedAt = 0 } = this.saved();
    const ready = this.state === 'idle' && compareVersions(installed, this.o.current) > 0;
    return { on: this.o.enabled(), follows: this.follows(installed), version: this.o.current, state: ready ? 'ready' : this.state, next: ready ? installed : this.next, error: this.error, blocked: this.o.blocked(), checkedAt };
  }

  /** Looks at most every four hours over all windows. `force`: somebody asked. Never throws. */
  check({ force = false }: { force?: boolean } = {}): Promise<void> {
    this.running ||= this.run(force).finally(() => { this.running = null; });
    return this.running;
  }

  private async run(force: boolean): Promise<void> {
    const { current, now } = this.o;
    try {
      const { checkedAt = 0, installed = '' } = this.saved();
      const age = now() - checkedAt;
      if (this.o.blocked() || (!force && age >= 0 && age < CHECK_EVERY_MS)) return;
      if (!this.follows(installed)) return;
      this.save({ checkedAt: now() });
      this.set('checking');
      const newest = compareVersions(installed, current) > 0 ? installed : current;
      const update = pickUpdate(await this.o.releases(), { current: newest, betas: this.o.enabled(), platform: this.o.platform });
      if (!update) { this.set('idle'); return; }
      this.set('installing', { next: update.version });
      const file = path.join(this.o.dir, update.file);
      fs.mkdirSync(this.o.dir, { recursive: true });
      try {
        const { sha256 } = await this.o.download(update.url, { destFile: file, maxBytes: MAX_BYTES });
        if (sha256 !== update.sha256) throw new Error('The download is not the file GitHub lists.');
        await this.o.install(file);
      } finally { fs.rmSync(file, { force: true }); }
      this.save({ installed: update.version });
      this.set('idle');
      this.o.onInstalled(update.version);
    } catch (error) {
      this.set('error', { error: String((error as Error)?.message || error).split('\n')[0] });
    }
  }
}

module.exports = { BetaUpdates, pickUpdate, RELEASES_URL, CHECK_EVERY_MS };
