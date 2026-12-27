#!/usr/bin/env node
// Runs the checks of one commit on several real computers at once, over SSH:
//
//   node scripts/verify-release-nodes.mts <ssh host|local>... [--commit <ref>] [--vsix <folder>] [--only tests,hub] [--out <folder>]
//
// A host is a name that `ssh` knows. It needs Git and Node.js 24 or newer; Windows with cmd or PowerShell is fine. Nothing there is
// installed or changed outside ~/.clanker/release-check. No agent is called and no sign-in is used.
//
// --vsix is the folder with the packages CI built (gh run download, or gh release download). With it the background service and the
// editor are tested too. A check that could not run is "skipped" and never counts as passed (docs/agent-rules.md R8, R10).
import cp from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pickVsix } from './pick-vsix.mts';

interface Step { step: string; state: 'passed' | 'failed' | 'skipped'; seconds: number; detail: string; log?: string }
interface Computer { host: string; name: string; platform: string; node: string; dir: string; steps: Step[] }

const STEPS = ['tests', 'hub', 'editor'];
const root = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const option = (name: string, fallback = ''): string => { const at = args.indexOf(`--${name}`); return at < 0 ? fallback : args.splice(at, 2)[1] || fallback; };
const git = (...list: string[]): string => cp.execFileSync('git', list, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim();

const commit = git('rev-parse', '--verify', `${option('commit', 'HEAD')}^{commit}`);
const vsixDir = option('vsix');
const only = option('only', STEPS.join(',')).split(',');
const out = path.resolve(option('out', path.join(root, 'out', 'release-check')));
const hosts = args;
if (!hosts.length || hosts.some((host) => host.startsWith('-')) || only.some((step) => !STEPS.includes(step))) {
  console.error('usage: node scripts/verify-release-nodes.mts <ssh host|local>... [--commit <ref>] [--vsix <folder>] [--only tests,hub,editor] [--out <folder>]');
  process.exit(2);
}

const SSH = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=4'];

/** Runs Node over there. `code` arrives as base64 inside double quotes, which sh, cmd and PowerShell read the same way. */
function remote(host: string, code: string, input: string | Buffer | null = null, onLine: (line: string) => void = () => {}): Promise<string> {
  const packed = `eval(Buffer.from('${Buffer.from(code).toString('base64')}','base64').toString())`;
  const child = host === 'local' ? cp.spawn(process.execPath, ['-e', packed]) : cp.spawn('ssh', [...SSH, '--', host, `node -e "${packed}"`]);
  return new Promise((resolve, reject) => {
    let text = '', rest = '', wrong = '';
    child.stdout.setEncoding('utf8').on('data', (part: string) => {
      text += part;
      const lines = (rest + part).split('\n');
      rest = lines.pop() || '';
      for (const line of lines) onLine(line.trim());
    });
    child.stderr.setEncoding('utf8').on('data', (part: string) => { wrong = (wrong + part).slice(-4000); });
    child.on('error', reject);
    child.on('close', (status) => (status === 0 ? resolve(text) : reject(new Error(wrong.trim().split('\n').slice(-3).join(' ') || `ended with ${status}`))));
    child.stdin.on('error', () => { /* it ended early; `close` says why */ });
    child.stdin.end(input ?? '');
  });
}

const hash = (file: string): string => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const HERE = `const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),dir=path.join(os.homedir(),'.clanker','release-check');fs.mkdirSync(dir,{recursive:true});`;

async function send(host: string, name: string, bytes: Buffer): Promise<void> {
  await remote(host, `${HERE}process.stdin.pipe(fs.createWriteStream(path.join(dir,${JSON.stringify(name)})))`, bytes);
}

/** Only the commits the computer does not have yet. */
async function sendCode(host: string, known: string[], work: string): Promise<void> {
  const file = path.join(work, `${crypto.randomUUID()}.bundle`);
  const have = known.filter((id) => { try { git('cat-file', '-e', `${id}^{commit}`); return true; } catch { return false; } });
  // An older commit than the last one there is part of what it has.
  if (have.some((id) => { try { git('merge-base', '--is-ancestor', commit, id); return true; } catch { return false; } })) return;
  const ref = `refs/clanker/release-check/${process.pid}-${path.basename(file, '.bundle')}`;
  git('update-ref', ref, commit);
  try { git('bundle', 'create', '-q', file, ref, ...have.map((id) => `^${id}`)); } finally { git('update-ref', '-d', ref); }
  await send(host, 'code.bundle', fs.readFileSync(file));
}

async function check(host: string, work: string): Promise<Computer> {
  const say = (text: string) => console.log(`${host.padEnd(16)} ${text}`);
  const probe = `${HERE}const {execFileSync}=require('node:child_process');let known=[];try{known=execFileSync('git',['--git-dir',path.join(dir,'code.git'),'for-each-ref','--format=%(objectname)'],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).split('\\n').filter(Boolean)}catch{}console.log(JSON.stringify({name:os.type()+' '+os.release(),platform:process.platform+'-'+process.arch,arch:process.arch,os:process.platform,node:process.version,dir,known}))`;
  const computer: Computer = { host, name: '', platform: '', node: '', dir: '', steps: [] };
  try {
    const there = JSON.parse((await remote(host, probe)).trim().split('\n').at(-1) || '{}');
    Object.assign(computer, { name: there.name, platform: there.platform, node: there.node, dir: there.dir });
    say(`${there.name}, Node ${there.node}`);
    await sendCode(host, there.known, work);
    let vsix = '';
    if (vsixDir) {
      const { file } = pickVsix(path.resolve(vsixDir), there.os, there.arch);
      vsix = path.basename(file);
      const has = (await remote(host, `${HERE}try{console.log(require('node:crypto').createHash('sha256').update(fs.readFileSync(path.join(dir,${JSON.stringify(vsix)}))).digest('hex'))}catch{console.log('')}`)).trim();
      if (has !== hash(file)) await send(host, vsix, fs.readFileSync(file));
    }
    await send(host, 'runner.mts', fs.readFileSync(path.join(root, 'scripts', 'release-node-runner.mts')));
    const order = JSON.stringify({ commit, vsix, only });
    const start = `${HERE}const c=require('node:child_process').spawn(process.execPath,[path.join(dir,'runner.mts'),${JSON.stringify(order)}],{stdio:'inherit',windowsHide:true});c.on('exit',(s)=>process.exit(s??1));process.stdin.on('end',()=>{}).resume()`;
    await remote(host, start, null, (line) => {
      if (!line.startsWith('{')) return;
      const step = JSON.parse(line) as Step;
      computer.steps.push(step);
      say(`${step.state.padEnd(8)} ${step.step} (${step.seconds} s)${step.detail ? `: ${step.detail}` : ''}`);
    });
  } catch (error) {
    computer.steps.push({ step: 'connection', state: 'failed', seconds: 0, detail: String((error as Error).message).slice(0, 400) });
    say(`failed   ${computer.steps.at(-1)!.detail}`);
  }
  return computer;
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-release-check-'));
let computers: Computer[];
try { computers = await Promise.all(hosts.map((host) => check(host, work))); } finally { fs.rmSync(work, { recursive: true, force: true }); }

fs.mkdirSync(out, { recursive: true });
const packages = vsixDir ? fs.readdirSync(path.resolve(vsixDir)).filter((name) => name.endsWith('.vsix')).map((name) => `${name} sha256:${hash(path.join(path.resolve(vsixDir), name))}`) : [];
const failed = computers.some((one) => one.steps.some((step) => step.state === 'failed'));
const skipped = computers.flatMap((one) => one.steps.filter((step) => step.state === 'skipped').map((step) => `${step.step} on ${one.platform}: ${step.detail}`));
// The host names stay out of the evidence: it goes into public pull requests.
const evidence = ['```evidence', `head: ${commit}`, ...(packages.length ? [`artifacts: ${packages.join(' ')}`] : []),
  ...computers.map((one) => `computer: ${one.platform || 'unknown'} (${one.name || 'not reached'}, Node ${one.node || '?'}) ${one.steps.map((step) => `${step.step}=${step.state}`).join(' ')}`),
  `unverified: ${skipped.length ? skipped.join('; ') : 'nothing that was asked for'}`, '```'].join('\n');
fs.writeFileSync(path.join(out, `${commit.slice(0, 12)}.json`), `${JSON.stringify({ commit, at: new Date().toISOString(), packages, computers }, null, 2)}\n`);
fs.writeFileSync(path.join(out, `${commit.slice(0, 12)}.md`), `${evidence}\n`);
console.log(`\n${evidence}\n\n${failed ? 'NOT ready.' : skipped.length ? 'Passed, with gaps.' : 'Passed.'} Details: ${path.join(out, `${commit.slice(0, 12)}.json`)}`);
process.exitCode = failed ? 1 : 0;
