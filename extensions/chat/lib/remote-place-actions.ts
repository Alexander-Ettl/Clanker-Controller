'use strict';

// What the chip and the strip above the composer can do for a chat: choose the computer it runs on, bring its changes here
// or take them back, look at them, and answer a suggestion from somebody else.

const { isUnreachable } = require('./remote-chat-run.ts');
const { cloudRows, isGitHub, cloudPage } = require('./cloud-place.ts');

type Json = Record<string, any>;

interface Tools {
  /** A modal question; resolves to the chosen button or undefined. */
  ask(text: string, detail: string, ...choices: string[]): Promise<string | undefined>;
  /** Lets the person pick one of the changed files. */
  pick(items: Json[], title: string): Promise<Json | undefined>;
  /** Opens one file as it was sent and as it is now over there. */
  showDiff(root: string, base: string, result: string, change: Json, label: string): Promise<void>;
  openSettings(): void;
  /** A list to choose from, a line to type, and a note with buttons: the editor's own. */
  choose(items: Json[], title: string, hint: string): Promise<Json | undefined>;
  input(title: string, hint: string): Promise<string | undefined>;
  tell(text: string, detail: string, ...choices: string[]): Promise<string | undefined>;
  copy(text: string): Promise<void>;
  /** The project's address on the server its code comes from, or ''. */
  origin(run: any): Promise<string>;
  openPage(url: string): Promise<void>;
  panel: any;
}

const codeOf = (error: unknown): string => String((error as { code?: unknown } | null)?.code || '');
const textOf = (error: unknown): string => String((error as Error)?.message || error).split('\n')[0];
const files = (count: number): string => (count === 1 ? 'One file' : `${count} files`);
const names = (list: string[]): string => list.slice(0, 5).join(', ') + (list.length > 5 ? ` and ${list.length - 5} more` : '');

function popover(host: any, panel: any, github: boolean): Json {
  const run = host.run;
  const view = panel.view();
  return {
    type: 'placePopover', chatId: run.chat.id, current: run.placeMessage().place,
    available: view.available, error: view.error, busy: Boolean(run.turn || run.starting),
    nodes: view.nodes.map(({ id, label, host: address, state, busy, problem }: Json) => ({ id, label, host: address, state, busy, problem: problem?.text || '' })),
    clouds: github ? cloudRows() : [],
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
    if (codeOf(error) === 'CLOUD_KEEPS') {
      const without = 'Move without them';
      if (await tools.ask(textOf(error), 'Get them first with “Get changes” above the message field. Without them the chat moves with the words only; the changes stay in Codex’s cloud.', without) === without) await move({ withoutChanges: true });
      return;
    }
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

const HTTPS = /^https:/;

function reachHint(web: Json, name: string): string {
  if (web.publicUrl) return HTTPS.test(web.publicUrl) ? '' : 'The address is not encrypted. Use it only in a network you trust.';
  if (web.reach === 'tailscale') return `${name} reaches the page through Tailscale: share this computer with them in Tailscale’s admin console first.`;
  return web.reach === 'lan' ? `${name} has to be in the same network as that computer.` : 'The page answers only on that computer itself. Set an address for your devices in Settings first.';
}

/**
 * Who else sees this one chat. A guest reads what was said, without commands and tool output, and suggests messages.
 * Only the owner sends them, so nobody works through somebody else's subscription.
 */
async function guests(run: any, tools: Tools): Promise<void> {
  const { nodeId } = run.chat.place;
  const chatId = run.chat.id;
  const hub = (request: Json): Promise<Json> => run.link.call('clanker/hub.web', request);
  const web = await hub({ action: 'status' });
  if (!web.running) {
    const open = 'Open Settings';
    if (await tools.tell(`Guests open this chat in their browser, on a page that ${run.label} serves.`, `Turn on “Phone and browser” for ${run.label} in Settings, Remote. Then invite somebody here.${web.problem ? `\n\n${web.problem}` : ''}`, open) === open) tools.openSettings();
    return;
  }
  const all: Json[] = web.devices.filter((device: Json) => device.role === 'guest');
  const here = all.filter((guest) => guest.chats?.includes(chatId));
  const others = all.filter((guest) => !guest.chats?.includes(chatId));
  const open: Json[] = web.invites.filter((invite: Json) => invite.role === 'guest' && invite.chats?.includes(chatId));
  const picked = await tools.choose([
    { label: 'Invite somebody…', act: 'new' },
    ...here.map((guest) => ({ label: guest.name, description: 'reads and suggests · choose to remove', act: 'remove', guest })),
    ...open.map((guest) => ({ label: guest.name || 'Invitation', description: 'invited, not opened yet · choose to take back', act: 'remove', guest })),
    ...others.map((guest) => ({ label: guest.name, description: 'knows another chat · choose to share this one too', act: 'share', guest })),
  ], 'Guests of this chat', 'A guest reads this chat and suggests messages. Only you send them.');
  if (!picked) return;
  const { guest } = picked;
  if (picked.act === 'share') {
    await hub({ action: 'change', id: guest.id, chats: [...(guest.chats || []), chatId] });
    run.post({ type: 'notice', text: `${guest.name} can open this chat now.` });
  } else if (picked.act === 'remove') {
    const rest = (guest.chats || []).filter((id: string) => id !== chatId);
    await hub(rest.length && here.includes(guest) ? { action: 'change', id: guest.id, chats: rest } : { action: 'remove', id: guest.id });
    run.post({ type: 'notice', text: `${guest.name || 'The invitation'} no longer opens this chat.` });
  } else {
    const name = (await tools.input('Who do you invite?', 'A name. You see it next to their suggestions.'))?.trim();
    if (!name) return;
    const invite = await tools.panel.invite(nodeId, { role: 'guest', name, chats: [chatId] });
    if (!invite?.url) throw new Error(tools.panel.statusOf(nodeId).phone.error || 'The invitation has no address yet. Set one in Settings, Remote.');
    const copy = 'Copy link';
    const hint = reachHint(web, name);
    if (await tools.tell(`Send this link to ${name}: ${invite.url}`, `It opens this chat once, on one device, within 24 hours. ${name} sees what was said and that steps ran, but no commands and no output.${hint ? `\n\n${hint}` : ''}`, copy) === copy) await tools.copy(invite.url);
  }
}

/** Returns false when the message is not about the place of a chat. */
async function handlePlaceMessage(host: any, message: Json, tools: Tools): Promise<boolean> {
  const run = host.run;
  if (!['placeMenu', 'setPlace', 'placeAction', 'decideSuggestion'].includes(message.type)) return false;
  if (!run || (message.chatId && message.chatId !== run.chat.id)) return true;
  try {
    if (message.type === 'placeMenu') {
      const github = isGitHub(await tools.origin(run));
      host.panel.webview.postMessage(popover(host, tools.panel, github));
      await tools.panel.load();
      if (host.run === run) host.panel.webview.postMessage({ ...popover(host, tools.panel, github), refresh: true });
    } else if (message.type === 'setPlace') await setPlace(host, message.nodeId ? String(message.nodeId) : null, tools);
    else if (message.type === 'decideSuggestion') await run.decideSuggestion?.({ id: String(message.id || ''), accept: message.accept === true, text: message.text ? String(message.text) : '' });
    else if (message.action === 'settings') tools.openSettings();
    else if (run.chat.place) {
      if (message.action === 'retry') await run.link.retryNow();
      else if (message.action === 'apply') await apply(run, tools);
      else if (message.action === 'undo') await undo(run);
      else if (message.action === 'show') await show(run, tools);
      else if (message.action === 'cloudFetch') await run.askCloud('fetch');
      else if (message.action === 'cloudLook') await run.askCloud('look');
      else if (message.action === 'cloudOpen') { const page = cloudPage(run.chat.place.task?.url); if (page) await tools.openPage(page); }
      else if (message.action === 'guests') await guests(run, tools);
    }
  } catch (error) {
    if (message.action !== 'retry') run.post({ type: 'notice', text: textOf(error) }); // a failed retry shows in the strip
  } finally {
    if (host.run?.placeMessage) host.panel.webview.postMessage(host.run.placeMessage());
  }
  return true;
}

module.exports = { handlePlaceMessage };
