'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { pathToFileURL } = require('node:url');

const run = promisify(execFile);
const formats = new Set(['.doc', '.docx', '.pptx', '.xls', '.xlsx', '.pages', '.numbers', '.key']);
const iworkFormats = new Set(['.pages', '.numbers', '.key']);
const pending = new Map();

/** CRC32 table for packing macOS iWork directory bundles into standard stored ZIP archives. */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Packs a list of `{ name, data: Buffer }` entries into an uncompressed (method 0) ZIP Buffer. */
function packStoredZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);
    locals.push(local, data);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centrals.push(central);
    offset += local.length + data.length;
  }
  const cdSize = centrals.reduce((s, b) => s + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

/** Packs previewable files from a macOS iWork directory bundle (`.pages/`, `.numbers/`, `.key/`) into a ZIP buffer. */
async function packIworkBundle(dir, limit) {
  const want = /^(?:quicklook\/(?:preview\.pdf|thumbnail\.(?:jpe?g|png))|preview(?:-web)?\.(?:jpe?g|png|pdf)|index\.(?:xml|apxl)|index\/.+\.iwa)$/i;
  const entries = [];
  let total = 0;
  async function walk(rel, depth) {
    if (depth > 4 || entries.length >= 64) return;
    const list = await fs.readdir(rel ? path.join(dir, rel) : dir, { withFileTypes: true }).catch(() => []);
    for (const item of list) {
      const nextRel = rel ? `${rel}/${item.name}` : item.name;
      if (item.isDirectory()) {
        if (/^(?:quicklook|index)$/i.test(nextRel) || /^index\//i.test(nextRel)) await walk(nextRel, depth + 1);
      } else if (item.isFile() && want.test(nextRel)) {
        const full = path.join(dir, nextRel);
        const st = await fs.stat(full).catch(() => null);
        if (!st || !st.size || total + st.size > limit) continue;
        const data = await fs.readFile(full);
        entries.push({ name: nextRel, data });
        total += data.length;
      }
    }
  }
  await walk('', 0);
  if (!entries.length) throw new Error('This Apple iWork bundle has no previewable content.');
  return packStoredZip(entries);
}

async function convert(file, limit, asText) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clanker-office-'));
  try {
    const input = path.join(dir, 'document' + (asText ? '.txt' : path.extname(file).toLowerCase()));
    await fs.copyFile(file, input);
    if ((await fs.stat(input)).size > limit) throw new Error('Office file exceeds the preview size limit.');
    const profile = path.join(dir, 'profile');
    const user = path.join(profile, 'user');
    await fs.mkdir(user, { recursive: true });
    await fs.writeFile(path.join(user, 'registrymodifications.xcu'), `<oor:items xmlns:oor="http://openoffice.org/2001/registry">
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop><prop oor:name="BlockUntrustedRefererLinks" oor:op="fuse"><value>true</value></prop></item></oor:items>`);
    const bins = process.platform === 'win32'
      ? [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean).map(root => path.join(root, 'LibreOffice', 'program', 'soffice.com'))
      : process.platform === 'darwin' ? ['/Applications/LibreOffice.app/Contents/MacOS/soffice', 'soffice'] : ['soffice'];
    let installed = false;
    for (const bin of bins) {
      try {
        await run(bin, ['-env:UserInstallation=' + pathToFileURL(profile).href, '--headless', '--norestore', ...(asText ? ['--infilter=Text (encoded):UTF8'] : []), '--convert-to', 'pdf', '--outdir', dir, input],
          { cwd: dir, windowsHide: true, timeout: 40000, killSignal: 'SIGKILL' });
        installed = true;
        break;
      } catch (error) {
        if (error.code !== 'ENOENT') throw new Error(error.killed ? 'LibreOffice timed out rendering this file.' : 'LibreOffice could not render this file.');
      }
    }
    if (!installed) throw new Error('Install LibreOffice on the extension host to preview this layout.');
    const pdf = path.join(dir, 'document.pdf');
    const stat = await fs.stat(pdf).catch(() => null);
    if (!stat?.size) throw new Error('LibreOffice could not render this file. It may be damaged, password-protected, or require another LibreOffice component.');
    if (stat.size > limit) throw new Error('Rendered pages exceed the preview size limit.');
    return await fs.readFile(pdf);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function officePdf(file, limit, asText = false) {
  if (!asText && !formats.has(path.extname(file).toLowerCase())) throw new Error('Unsupported Office file.');
  const stat = await fs.stat(file);
  if (!stat.isFile() || stat.size > limit) throw new Error('Office file exceeds the preview size limit.');
  const key = JSON.stringify([file, stat.size, stat.mtimeMs, stat.ctimeMs, limit, asText]);
  if (pending.has(key)) return pending.get(key);
  if (pending.size >= 2) throw new Error('Two Office previews are loading. Try again when one finishes.');
  const job = convert(file, limit, asText).finally(() => pending.delete(key));
  pending.set(key, job);
  return job;
}

module.exports = { officePdf, formats, iworkFormats, packStoredZip, packIworkBundle };
