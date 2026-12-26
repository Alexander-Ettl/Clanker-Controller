'use strict';

// What the chip and the strip above the composer can do for a chat: choose the computer it runs on, bring its changes here
// or take them back, look at them, and answer a suggestion from somebody else.

const { isUnreachable } = require('./remote-chat-run.ts');

type Json = Record<string, any>;

interface Tools {
  /** A modal question; resolves to the chosen button or undefined. */
  ask(text: string, detail: string, ...choices: string[]): Promise<string | undefined>;
  /** Lets the person pick one of the changed files. */
  pick(items: Json[], title: string): Promise<Json | undefined>;
  /** Opens one file as it was sent and as it is now over there. */
  showDiff(root: string, base: string, result: string, change: Json, label: string): Promise<void>;
  openSettings(): void;
  panel: any;
}

const codeOf = (error: unknown): string => String((error as { code?: unknown } | null)?.code || '');
const textOf = (error: unknown): string => String((error as Error)?.message || error).split('\n')[0];
const files = (count: number): string => (count === 1 ? 'One file' : `${count} files`);
const names = (list: string[]): string => list.slice(0, 5).join(', ') + (list.length > 5 ? ` and ${list.length - 5} more` : '');

function popover(host: any, panel: any): Json {
  const run = host.run;
  const view = panel.view();
  return {
    type: 'placePopover', chatId: run.chat.id, current: run.placeMessage().place,
    available: view.available, error: view.error, busy: Boolean(run.turn || run.starting),
    nodes: view.nodes.map(({ id, label, host: address, state, busy, problem }: Json) => ({ id, label, host: address, state, busy, problem: problem?.text || '' })),
  };
}

async function setPlace(host: any, nodeId: string | null, tools: Tools): Promise<void> {
  const run = host.run;
  const chatId = run.chat.id;
  const label = run.label || '';
  const manager = host.deps.chatWindowManager;
  const busy = (text: string) => run.post({ type: 'placeBusy', chatId, text });
  const move = async (options: Json = {}) => {
    busy(run.chat.place ? `Bringing the work from ${label} here…` : 'Moving the chat…');
    try { await manager.setChatPlace(chatId, nodeId, options); } finally { busy(''); }
  };
  try { await move(); } catch (error) {
    if (codeOf(error) === 'CONFLICTS') {
      const both = 'Bring both versions';
      const without = 'Move without the changes';
      const choice = await tools.ask(textOf(error), `Bring both versions: the files get conflict marks, so you or the agent can choose. Move without the changes: they stay on ${label}.`, both, without);
      if (choice) await move(choice === both ? { marks: true } : { withoutChanges: true });
      return;
    }
    if (!run.chat.place || !isUnreachable(error) && !/^NODE_/.test(codeOf(error))) throw error;
    const without = 'Move anyway';
    if (await tools.ask(`${label} cannot be reached.`, `What the agent changed there since the last time cannot be brought here now. It stays on ${label}, and a turn that runs there goes on.`, without) === without) await move({ withoutChanges: true });
  }
}

async function apply(run: any, tools: Tools): Promise<void> {
  const label = run.label;
  let done = await run.applyResult();
  if (!done.applied && done.conflicts?.length) {
    const both = 'Bring both versions';
    if (await tools.ask(`${done.conflicts.length === 1 ? 'One file was' : `${done.conflicts.length} files were`} changed both here and on ${label}.`, `${names(done.conflicts)}\n\nBring both versions: these files get conflict marks, so you or the agent can choose. You can undo it.`, both) !== both) return;
    done = await run.applyResult({ marks: true });
  }
  if (done.message) run.post({ type: 'notice', text: done.message });
  else if (!done.applied) run.post({ type: 'notice', text: `Nothing was changed here: ${names(done.conflicts || [])} would be overwritten.` });
}

async function undo(run: any): Promise<void> {
  const done = await run.undoApplied();
  if (!done.applied) run.post({ type: 'notice', text: `Nothing was undone: ${files((done.conflicts || []).length).toLowerCase()} from ${run.label} ${(done.conflicts || []).length === 1 ? 'was' : 'were'} edited here since (${names(done.conflicts || [])}).` });
}

async function show(run: any, tools: Tools): Promise<void> {
  const got = await tools.panel.nodes.call('clanker/nodes.diffCode', run.codeParams());
  if (!got.changes?.length) { run.post({ type: 'notice', text: `Nothing was changed on ${run.label}.` }); return; }
  const change = got.changes.length === 1 ? got.changes[0] : await tools.pick(got.changes, `Changes on ${run.label}`);
  if (change) await tools.showDiff(got.root, got.base, got.result, change, run.label);
}

/** Returns false when the message is not about the place of a chat. */
async function handlePlaceMessage(host: any, message: Json, tools: Tools): Promise<boolean> {
  const run = host.run;
  if (!['placeMenu', 'setPlace', 'placeAction', 'decideSuggestion'].includes(message.type)) return false;
  if (!run || (message.chatId && message.chatId !== run.chat.id)) return true;
  try {
    if (message.type === 'placeMenu') {
      host.panel.webview.postMessage(popover(host, tools.panel));
      await tools.panel.load();
      if (host.run === run) host.panel.webview.postMessage({ ...popover(host, tools.panel), refresh: true });
    } else if (message.type === 'setPlace') await setPlace(host, message.nodeId ? String(message.nodeId) : null, tools);
    else if (message.type === 'decideSuggestion') await run.decideSuggestion?.({ id: String(message.id || ''), accept: message.accept === true, text: message.text ? String(message.text) : '' });
    else if (message.action === 'settings') tools.openSettings();
    else if (run.chat.place) {
      if (message.action === 'retry') await run.link.retryNow();
      else if (message.action === 'apply') await apply(run, tools);
      else if (message.action === 'undo') await undo(run);
      else if (message.action === 'show') await show(run, tools);
    }
  } catch (error) {
    if (message.action !== 'retry') run.post({ type: 'notice', text: textOf(error) }); // a failed retry shows in the strip
  } finally {
    if (host.run?.placeMessage) host.panel.webview.postMessage(host.run.placeMessage());
  }
  return true;
}

module.exports = { handlePlaceMessage };
