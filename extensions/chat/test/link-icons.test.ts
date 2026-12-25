'use strict';

// Icons of sites linked in the composer: who may be asked, what counts as an icon, and that a site is asked once.
const test: typeof import('node:test').default = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs') = require('node:fs');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const { LinkIcons, publicHost, privateAddress, imageUrl, iconLinks } = require('../lib/link-icons.ts');

const PNG = Buffer.from('89504e470d0a1a0a0000', 'hex');
type Page = { status?: number; location?: string; body?: Buffer | string };
function fixture(t: any, pages: Record<string, Page | Error>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'link-icons-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const asked: string[] = [], clock = { now: 1_000_000 };
  const get = async (url: URL) => {
    asked.push(url.href);
    const page = pages[url.href] || { status: 404 };
    if (page instanceof Error) throw page;
    return { status: page.status || 200, location: page.location || '', body: Buffer.from(page.body || '') };
  };
  const make = () => new LinkIcons({ dir, get, now: () => clock.now });
  return { icons: make(), make, asked, clock, dir };
}

test('only public names are asked', async (t) => {
  assert.equal(publicHost('YouTube.com'), 'youtube.com');
  assert.equal(publicHost('münchen.de'), 'xn--mnchen-3ya.de');
  for (const host of ['localhost', '127.0.0.1', '10.0.0.5', '0x7f.1', '[::1]', 'intranet', 'wiki.corp', 'nas.local', 'a.internal', 'x.com/path', 'x.com:8080', 'me@x.com', '../../etc/x.com', '', null, {}]) assert.equal(publicHost(host), '', String(host));
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '0.0.0.0']) assert.equal(privateAddress(ip), true, ip);
  for (const ip of ['142.250.185.78', '2a00:1450:4001:82a::200e']) assert.equal(privateAddress(ip), false, ip);
  const f = fixture(t, { 'https://a.com/favicon.ico': { status: 302, location: 'http://a.com/i' }, 'https://a.com/': { status: 302, location: 'https://router.local/' } });
  assert.equal(await f.icons.icon('a.com'), null);
  assert.deepEqual(f.asked, ['https://a.com/favicon.ico', 'https://a.com/'], 'a redirect cannot lead into the network or off https');
});

test('a site is asked once, and again after a month', async (t) => {
  const f = fixture(t, { 'https://a.com/favicon.ico': { status: 301, location: 'https://www.a.com/favicon.ico' }, 'https://www.a.com/favicon.ico': { body: PNG } });
  const [one, two] = await Promise.all([f.icons.icon('a.com'), f.icons.icon('A.com')]);
  assert.match(one, /^data:image\/png;base64,/);
  assert.equal(two, one);
  assert.equal(await f.make().icon('a.com'), one, 'also after a restart');
  assert.equal(f.asked.length, 2);
  f.clock.now += 31 * 86_400_000;
  await f.icons.icon('a.com');
  assert.equal(f.asked.length, 4);
});

test('a site without the usual file is read for the icon it names', async (t) => {
  const f = fixture(t, {
    'https://b.com/favicon.ico': { body: '<!doctype html><title>Not found</title>' },
    'https://b.com/': { body: '<head><link rel="stylesheet" href="/x.css"><link sizes=180x180 rel="apple-touch-icon" href="/big.png"><link rel="shortcut icon" type="image/svg+xml" href=\'/i.svg?a=1&amp;b=2\'></head>' },
    'https://b.com/i.svg?a=1&b=2': { body: '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>' },
  });
  assert.match(await f.icons.icon('b.com'), /^data:image\/svg\+xml/);
  assert.deepEqual(iconLinks('<link rel="icon" sizes="192x192" href="/l.png"><link rel=icon sizes=32x32 href=s.png>', new URL('https://b.com/a/')).map(String), ['https://b.com/a/s.png', 'https://b.com/l.png']);
  assert.equal(imageUrl(Buffer.from('<html><svg></svg></html>')), '', 'an error page is no picture');
  assert.equal(imageUrl(Buffer.alloc(200_000, PNG)), '');
});

test('having no icon is remembered for a day, being offline for minutes and not on disk', async (t) => {
  const f = fixture(t, { 'https://off.com/favicon.ico': new Error('offline') });
  for (let i = 0; i < 2; i++) { assert.equal(await f.icons.icon('none.com'), null); assert.equal(await f.icons.icon('off.com'), null); }
  assert.equal(f.asked.length, 3);
  assert.deepEqual(fs.readdirSync(f.dir), ['none.com.json']);
  f.clock.now += 6 * 60_000;
  await f.icons.icon('off.com');
  assert.equal(f.asked.length, 4);
});
