'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { pathToFileURL } = require('node:url');

const run = promisify(execFile);
const formats = new Set(['.doc', '.docx', '.pptx', '.xls', '.xlsx']);
const pending = new Map();

async function convert(file, limit) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clanker-office-'));
  try {
    const input = path.join(dir, 'document' + path.extname(file).toLowerCase());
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
        await run(bin, ['-env:UserInstallation=' + pathToFileURL(profile).href, '--headless', '--norestore', '--convert-to', 'pdf', '--outdir', dir, input],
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

async function officePdf(file, limit) {
  if (!formats.has(path.extname(file).toLowerCase())) throw new Error('Unsupported Office file.');
  const stat = await fs.stat(file);
  if (!stat.isFile() || stat.size > limit) throw new Error('Office file exceeds the preview size limit.');
  const key = JSON.stringify([file, stat.size, stat.mtimeMs, stat.ctimeMs, limit]);
  if (pending.has(key)) return pending.get(key);
  if (pending.size >= 2) throw new Error('Two Office previews are loading. Try again when one finishes.');
  const job = convert(file, limit).finally(() => pending.delete(key));
  pending.set(key, job);
  return job;
}

module.exports = { officePdf, formats };
