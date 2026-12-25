'use strict';

// `clanker-preview <command of a module>`: starts the module's own program, or says how to get it.

const path = require('node:path') as typeof import('node:path');
const { spawn } = require('node:child_process') as typeof import('node:child_process');

type Info = { id: string; title: string; status: string; dir?: string; commands: Record<string, string> };

/** Why a module's command cannot run now, in words an agent can act on. Empty when it can. */
function whyNot(info: Info): string {
  if (info.status === 'on') return '';
  if (info.status === 'blocked') return `This organisation does not allow the ${info.title} module on this computer.`;
  return `This needs the ${info.title} module, which is not installed. Ask for it with the clanker_module_install tool, or run: `
    + `~/.clanker/clanker-ctl module install ${info.id} --reason "<what you need it for>". Then run this command again.`;
}

/** Runs it as its own process with this terminal's input and output. `preview` is how it reaches the core again (`print`). */
function runModule(info: Info, argv: string[], preview: string): Promise<number> {
  const why = whyNot(info);
  if (why) throw new Error(why);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(info.dir!, 'main.js'), ...argv], { stdio: 'inherit', windowsHide: true, env: { ...process.env, CLANKER_PREVIEW: preview } });
    const signals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP'], pass = (signal: NodeJS.Signals) => { child.kill(signal); };
    for (const signal of signals) process.on(signal, pass);
    const done = () => { for (const signal of signals) process.off(signal, pass); };
    child.on('error', (error) => { done(); reject(new Error(`The ${info.title} module could not start: ${error.message}`)); });
    child.on('close', (code) => { done(); resolve(code ?? 1); });
  });
}

module.exports = { runModule, whyNot };
