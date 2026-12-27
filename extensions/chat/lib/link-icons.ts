'use strict';

// Site icons for links typed in the composer. The site itself is asked once for its small icon, over https and by host name only: the
// path of a link can hold private words and never leaves this computer. Results are kept on disk, so typing never waits for a site.

const dns = require('node:dns') as typeof import('node:dns');
const fs = require('node:fs') as typeof import('node:fs');
const https = require('node:https') as typeof import('node:https');
const net = require('node:net') as typeof import('node:net');
const path = require('node:path') as typeof import('node:path');

const MAX_ICON = 128 * 1024;
const MAX_PAGE = 512 * 1024;
const TIMEOUT_MS = 6000;
const MAX_HOPS = 4;
const MAX_AT_ONCE = 4;
const MAX_KEPT = 400;
const DAY = 86_400_000;
const KEEP_ICON_MS = 30 * DAY;
const KEEP_NONE_MS = DAY;
/** After a network error, e.g. offline. Not written to disk. */
const RETRY_MS = 5 * 60_000;

type Reply = { status: number; location: string; body: Buffer };
type Get = (url: URL, limit: number, done?: (chunk: Buffer) => boolean) => Promise<Reply>;

/** A name on the public internet. Intranet names, addresses and localhost are never asked. */
function publicHost(raw: unknown): string {
  let host = String(raw || '').trim().replace(/\.$/, '');
  if (/[/?#@:\\\s]/.test(host)) return '';
  try { host = new URL(`https://${host}`).hostname; } catch { return ''; } // also turns münchen.de into its ASCII form
  if (host.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,24}|xn--[a-z0-9-]{2,59})$/.test(host)) return '';
  return /\.(?:local|localhost|internal|intranet|lan|home|corp|private|test|example|invalid|onion|arpa)$/.test(host) ? '' : host;
}

const PRIVATE = new net.BlockList();
for (const [address, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]] as const) PRIVATE.addSubnet(address, bits, 'ipv4');
for (const [address, bits] of [['::', 127], ['64:ff9b::', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) PRIVATE.addSubnet(address, bits, 'ipv6');
const privateAddress = (address: string): boolean => PRIVATE.check(address, net.isIPv6(address) ? 'ipv6' : 'ipv4');

/** A public name can still point into the local network, so the address the connection really uses is checked. */
const lookup = ((host: string, options: any, callback: any) => {
  dns.lookup(host, options, (error: any, address: any, family: any) => {
    const found: { address: string }[] = error ? [] : Array.isArray(address) ? address : [{ address }];
    if (found.some((a) => privateAddress(a.address))) callback(new Error('This name leads into a private network.'));
    else callback(error, address, family);
  });
}) as any;

/** One https request. `done` ends it early once enough has arrived. */
const getHttps: Get = (url, limit, done = () => false) => new Promise((resolve, reject) => {
  const request = https.get(url, { lookup, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; link icon)', Accept: 'image/*,text/html;q=0.8' } }, (response) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const finish = () => { clearTimeout(timer); resolve({ status: response.statusCode || 0, location: String(response.headers.location || ''), body: Buffer.concat(chunks) }); };
    response.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
      size += chunk.length;
      if (size <= limit && !done(chunk)) return;
      finish();
      request.destroy();
    });
    response.on('end', finish);
    response.on('error', reject);
  });
  const timer = setTimeout(() => request.destroy(new Error('The site did not answer in time.')), TIMEOUT_MS);
  request.on('error', (error) => { clearTimeout(timer); reject(error); });
});

/** The image as a data URL, judged by its content because servers send error pages under any type. SVG runs no scripts inside <img>. */
function imageUrl(data: Buffer): string {
  if (!data.length || data.length > MAX_ICON) return '';
  const hex = data.subarray(0, 12).toString('hex'), text = data.subarray(0, 1024).toString('utf8').trimStart();
  const type = hex.startsWith('89504e47') ? 'image/png' : hex.startsWith('00000100') ? 'image/x-icon' : hex.startsWith('ffd8ff') ? 'image/jpeg' : hex.startsWith('47494638') ? 'image/gif'
    : hex.startsWith('52494646') && hex.endsWith('57454250') ? 'image/webp' : /^(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*|<!doctype svg[^>]*>\s*)*<svg[\s>]/i.test(text) ? 'image/svg+xml' : '';
  return type && `data:${type};base64,${data.toString('base64')}`;
}

/** Icon addresses a page names in its head, small ones first: they are drawn at the height of a letter. */
function iconLinks(html: string, base: URL): URL[] {
  const attribute = (tag: string, name: string): string => { const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag); return m ? m[1] ?? m[2] ?? m[3] : ''; };
  const found: { url: URL; rank: number }[] = [];
  for (const [tag] of html.matchAll(/<link\s[^>]*>/gi)) {
    const rel = attribute(tag, 'rel').toLowerCase().split(/\s+/);
    if (!rel.includes('icon') && !rel.includes('apple-touch-icon')) continue;
    const size = parseInt(attribute(tag, 'sizes'), 10) || 0;
    try { found.push({ url: new URL(attribute(tag, 'href').replaceAll('&amp;', '&'), base), rank: rel.includes('icon') ? Math.abs((size || 32) - 32) : 1000 }); } catch { /* not an address */ }
  }
  return found.sort((a, b) => a.rank - b.rank).map((f) => f.url).slice(0, 2);
}

class LinkIcons {
  dir: string;
  get: Get;
  now: () => number;
  private running = new Map<string, Promise<string | null>>();
  private failed = new Map<string, number>();
  private active = 0;
  private waiting: (() => void)[] = [];

  constructor({ dir, get = getHttps, now = Date.now }: { dir: string; get?: Get; now?: () => number }) {
    this.dir = dir;
    this.get = get;
    this.now = now;
  }

  /** The icon of a site as a data URL, or null when it has none or may not be asked. Never throws. */
  icon(raw: unknown): Promise<string | null> {
    const host = publicHost(raw);
    if (!host || (this.failed.get(host) || 0) > this.now()) return Promise.resolve(null);
    let run = this.running.get(host);
    if (!run) {
      run = this.find(host).finally(() => this.running.delete(host));
      this.running.set(host, run);
    }
    return run;
  }

  private async find(host: string): Promise<string | null> {
    const file = path.join(this.dir, `${host}.json`);
    try {
      const kept = JSON.parse(await fs.promises.readFile(file, 'utf8')) as { at: number; icon: string | null };
      if (this.now() - kept.at < (kept.icon ? KEEP_ICON_MS : KEEP_NONE_MS)) return kept.icon;
    } catch { /* not asked before */ }
    if (this.active >= MAX_AT_ONCE) await new Promise<void>((resolve) => { this.waiting.push(resolve); });
    this.active += 1;
    try {
      const icon = await this.fetchIcon(host);
      try {
        await fs.promises.mkdir(this.dir, { recursive: true });
        await fs.promises.writeFile(file, JSON.stringify({ at: this.now(), icon }), { mode: 0o600 });
        await this.prune();
      } catch { /* it is asked again next time */ }
      return icon;
    } catch {
      this.failed.set(host, this.now() + RETRY_MS);
      return null;
    } finally {
      this.active -= 1;
      this.waiting.shift()?.();
    }
  }

  /** Follows redirects only to public https addresses. */
  private async follow(url: URL, limit: number, done?: (chunk: Buffer) => boolean): Promise<{ url: URL; body: Buffer } | null> {
    for (let hop = 0; hop <= MAX_HOPS; hop++) {
      if (url.protocol !== 'https:' || url.port || url.username || !publicHost(url.hostname)) return null;
      const reply = await this.get(url, limit, done);
      if (reply.status >= 300 && reply.status < 400 && reply.location) { url = new URL(reply.location, url); continue; }
      return reply.status === 200 ? { url, body: reply.body } : null;
    }
    return null;
  }

  private async fetchIcon(host: string): Promise<string | null> {
    // Most sites have this one, and it is a single small request.
    const usual = await this.follow(new URL(`https://${host}/favicon.ico`), MAX_ICON);
    const direct = usual && imageUrl(usual.body);
    if (direct) return direct;
    let tail = '';
    const page = await this.follow(new URL(`https://${host}/`), MAX_PAGE, (chunk) => { const text = tail + chunk.toString('latin1'); tail = text.slice(-8); return /<\/head/i.test(text); });
    for (const url of page ? iconLinks(page.body.toString('utf8'), page.url) : []) {
      if (url.protocol === 'data:') continue;
      const icon = await this.follow(url, MAX_ICON).catch(() => null), image = icon && imageUrl(icon.body);
      if (image) return image;
    }
    return null;
  }

  private async prune(): Promise<void> {
    const names = await fs.promises.readdir(this.dir);
    if (names.length <= MAX_KEPT) return;
    const aged = await Promise.all(names.map(async (name) => { const file = path.join(this.dir, name); return { file, at: (await fs.promises.stat(file)).mtimeMs }; }));
    await Promise.all(aged.sort((a, b) => a.at - b.at).slice(0, names.length - MAX_KEPT * 0.8).map((old) => fs.promises.rm(old.file, { force: true })));
  }
}

module.exports = { LinkIcons, publicHost, privateAddress, imageUrl, iconLinks };
