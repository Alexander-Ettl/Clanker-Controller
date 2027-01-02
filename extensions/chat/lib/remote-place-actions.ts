'use strict';

// What the chip and the strip above the composer can do for a chat: choose the computer it runs on, bring its changes here
// or take them back, look at them, and answer a suggestion from somebody else.

const { isUnreachable } = require('./remote-chat-run.ts');
const { CLOUDS, cloudRow, pickPrivateCloudHub, isGitHub, cloudPage } = require('./cloud-place.ts');
const { chatsOn, elsewhereRow, elsewhereOf, chatItem } = require('./remote-chats-elsewhere.ts');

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

function popover(host: any, panel: any, github: boolean, elsewhere: Json[] = []): Json {
  const run = host.run;
  const view = panel.view();
  const nodes = view.nodes.map(({ id, label, host: address, platform, state, busy, problem }: Json) => ({ id, label, host: address, platform, state, busy, problem: problem?.text || '', code: problem?.code || '' }));
  const privateHub = pickPrivateCloudHub(nodes, host.deps?.chatSync?.through?.() || '');
  return {
    type: 'placePopover', chatId: run.chat.id, current: run.placeMessage().place,
    available: view.available, error: view.error, busy: Boolean(run.turn || run.starting),
    nodes,
    cloud: cloudRow(github, privateHub), clouds: Object.keys(CLOUDS),
    elsewhere,
  };
}

/** The list of places first, then what only the other computers have, as each of them answers. */
async function placeMenu(host: any, tools: Tools): Promise<void> {
  const { run } = host;
  const { panel } = tools;
  const manager = host.deps.chatWindowManager;
  const github = isGitHub(await tools.origin(run));
  const elsewhere: Json[] = [];
  const show = (refresh: boolean) => { if (host.run === run) host.panel.webview.postMessage({ ...popover(host, panel, github, elsewhere), ...(refresh ? { refresh } : {}) }); };
  show(false);
  await panel.load();
  show(true);
  void Promise.all(panel.nodes.known.map(async (node: Json) => {
    // One that is asleep or too old simply adds nothing here; its own row says why.
    const cards: Json[] = await chatsOn(panel.nodes, node.id, (id: string) => manager.knowsChat(id)).catch(() => []);
    if (cards.length) elsewhere.push(elsewhereRow(node.id, node.label, cards.length));
    show(true);
  }));
}

/** Lets the person pick a chat that only another computer has, and opens it in this window. Without `nodeId`: of all computers. */
async function openElsewhere(host: any, nodeId: string | null, tools: Tools): Promise<void> {
  const { nodes } = tools.panel;
  const manager = host.deps.chatWindowManager;
  if (!nodeId) await tools.panel.load();
  const from: Json[] = nodeId ? [nodes.get(nodeId)].filter(Boolean) : nodes.known;
  const answers = await Promise.allSettled(from.map((node) => chatsOn(nodes, node.id, (id: string) => manager.knowsChat(id))));
  const items = answers.flatMap((answer, at) => (answer.status === 'fulfilled' ? answer.value.map((card: Json) => ({ ...chatItem(card, from.length > 1 ? from[at].label : ''), nodeId: from[at].id })) : []));
  if (!items.length) {
    const failed = answers.findIndex((answer) => answer.status === 'rejected');
    host.run.post({ type: 'notice', text: failed >= 0 ? `${from[failed].label} cannot be reached: ${textOf((answers[failed] as PromiseRejectedResult).reason)}` : 'Every chat on your other computers is in this list already.' });
    return;
  }
  const picked = await tools.choose(items, 'Chats on your other computers', 'It stays there and goes on there. You see it and write here.');
  if (!picked) return;
  const missing = await manager.adoptChat(picked.nodeId, picked.chatId);
  await host.restoreChat(picked.chatId);
  if (missing) host.run.post({ type: 'notice', text: `“${missing}” is not among your projects here. You can go on in this chat; the changes stay on the other computer.` });
}

const APART = { separate: 'Use a separate folder', here: 'Merge into this folder' };
const apartText = (where: string): string => `This folder is on another branch than the work ${where}. A separate folder takes the work as it is, on its own branch, and this chat goes on there. Nothing changes here. Merge into this folder: conflicts are resolved first.`;

async function setPlace(host: any, nodeId: string | null, tools: Tools, first: Json = {}): Promise<void> {
  const run = host.run;
  const chatId = run.chat.id;
  const label = run.label || '';
  const manager = host.deps.chatWindowManager;
  const busy = (text: string) => {
    // setChatPlace swaps the run for this chat and detaches hosts from the old one; post to the live run so the clear reaches the webview.
    const current = (host.run?.chat?.id === chatId ? host.run : null) || manager.runs?.get?.(chatId) || run;
    current.post({ type: 'placeBusy', chatId, text });
    if (current !== run && run.hosts?.size) run.post({ type: 'placeBusy', chatId, text });
  };
  const move = async (options: Json = {}) => {
    busy(run.chat.place ? `Bringing the work from ${label} here…` : 'Moving the chat…');
    try { await manager.setChatPlace(chatId, nodeId, options); } finally { busy(''); }
  };
  const attempt = async (options: Json): Promise<void> => { try { await move(options); } catch (error) {
    if (codeOf(error) === 'CLOUD_KEEPS') {
      const without = 'Move without them';
      if (await tools.ask(textOf(error), 'Get them first with “Get changes” above the message field. Without them the chat moves with the words only; the changes stay in Codex’s cloud.', without) === without) await move({ withoutChanges: true });
      return;
    }
    if (codeOf(error) === 'CONFLICTS' && (error as { apart?: boolean }).apart) {
      const without = 'Move without the changes';
      const choice = await tools.ask(textOf(error), `${apartText(run.where)} Move without the changes: they stay ${run.where}.`, APART.separate, APART.here, without);
      if (choice) await attempt(choice === APART.separate ? { worktree: true } : choice === APART.here ? { here: true } : { withoutChanges: true });
      return;
    }
    if (codeOf(error) === 'CONFLICTS') {
      const both = 'Bring both versions';
      const without = 'Move without the changes';
      const why = (error as { autoMergeError?: string })?.autoMergeError ? `Automatic merge could not finish: ${(error as { autoMergeError?: string }).autoMergeError}\n\n` : '';
      const choice = await tools.ask(textOf(error), `${why}Bring both versions: the files get conflict marks, so you or the agent can choose. Move without the changes: they stay ${run.where}.`, both, without);
      if (choice) await move(choice === both ? { marks: true } : { withoutChanges: true });
      return;
    }
    if (codeOf(error) === 'NOT_BROUGHT') {
      const without = 'Move without the changes';
      if (await tools.ask(textOf(error), `Without them the chat moves with the words only; the changes stay ${run.where}.`, without) === without) await move({ withoutChanges: true });
      return;
    }
    if (!run.chat.place || !isUnreachable(error) && !/^NODE_/.test(codeOf(error))) throw error;
    const without = 'Move anyway';
    if (await tools.ask(`${label} cannot be reached.`, `What the agent changed there since the last time cannot be brought here now. It stays on ${label}, and a turn that runs there goes on.`, without) === without) await move({ withoutChanges: true });
  } };
  await attempt(first);
}

async function apply(host: any, tools: Tools): Promise<void> {
  const { run } = host;
  let done = await run.applyResult();
  if (!done.applied && done.apart) {
    const choice = await tools.ask(`${done.conflicts.length === 1 ? 'One file was' : `${done.conflicts.length} files were`} changed both here and ${run.where}.`, `${names(done.conflicts)}\n\n${apartText(run.where)}`, APART.separate, APART.here);
    if (choice === APART.separate) await setPlace(host, null, tools, { worktree: true });
    if (choice !== APART.here) return;
    done = await run.applyResult({ here: true });
  }
  if (!done.applied && done.conflicts?.length) {
    const both = 'Bring both versions';
    const why = done.autoMergeError ? `Automatic merge could not finish: ${done.autoMergeError}\n\n` : '';
    if (await tools.ask(`${done.conflicts.length === 1 ? 'One file was' : `${done.conflicts.length} files were`} changed both here and ${run.where}.`, `${names(done.conflicts)}\n\n${why}Bring both versions: these files get conflict marks, so you or the agent can choose. You can undo it.`, both) !== both) return;
    done = await run.applyResult({ marks: true, autoMerge: false });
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
  if (!got.changes?.length) { run.post({ type: 'notice', text: `Nothing was changed ${run.where}.` }); return; }
  const change = got.changes.length === 1 ? got.changes[0] : await tools.pick(got.changes, `Changes ${run.where}`);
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

/** Returns the available target machines for the queue right-click picker. */
async function queuePlaceMenu(host: any, tools: Tools): Promise<void> {
  const { run } = host;
  const { panel } = tools;
  const github = isGitHub(await tools.origin(run));
  const send = () => {
    if (host.run !== run) return;
    const view = panel.view();
    const nodes = view.nodes.map(({ id, label, host: address, platform, state, busy, problem }: Json) => ({
      id, label, host: address, platform, state, busy, problem: problem?.text || '', code: problem?.code || '',
    }));
    const privateHub = pickPrivateCloudHub(nodes, host.deps?.chatSync?.through?.() || '');
    host.panel.webview.postMessage({
      type: 'queuePlaceOptions',
      chatId: run.chat.id,
      current: run.placeMessage().place,
      nodes,
      cloud: cloudRow(github, privateHub),
    });
  };
  send();
  await panel.load();
  send();
}

/** Returns false when the message is not about the place of a chat. */
async function handlePlaceMessage(host: any, message: Json, tools: Tools): Promise<boolean> {
  const run = host.run;
  if (!['placeMenu', 'queuePlaceMenu', 'setPlace', 'placeAction', 'decideSuggestion'].includes(message.type)) return false;
  if (!run || (message.chatId && message.chatId !== run.chat.id)) return true;
  try {
    if (message.type === 'placeMenu') await placeMenu(host, tools);
    else if (message.type === 'queuePlaceMenu') await queuePlaceMenu(host, tools);
    else if (message.type === 'setPlace' && elsewhereOf(message.nodeId)) await openElsewhere(host, elsewhereOf(message.nodeId), tools);
    else if (message.type === 'setPlace') await setPlace(host, message.nodeId ? String(message.nodeId) : null, tools);
    else if (message.type === 'decideSuggestion') await run.decideSuggestion?.({ id: String(message.id || ''), accept: message.accept === true, text: message.text ? String(message.text) : '' });
    else if (message.action === 'settings') tools.openSettings();
    else if (run.chat.place) {
      if (message.action === 'retry') await run.link.retryNow();
      else if (message.action === 'apply') await apply(host, tools);
      else if (message.action === 'undo') await undo(run);
      else if (message.action === 'show') await show(run, tools);
      else if (message.action === 'cloudFetch') await run.askCloud('fetch', 'codex');
      else if (message.action === 'cloudLook') await run.askCloud('look', message.provider);
      else if (message.action === 'cloudStart') await run.handToGemini();
      else if (message.action === 'cloudOpen') { const page = cloudPage(run.task(message.provider)?.url); if (page) await tools.openPage(page); }
      else if (message.action === 'guests') await guests(run, tools);
    }
  } catch (error) {
    const target = host.run?.chat?.id === run.chat.id ? host.run : run;
    if (message.action !== 'retry') target.post({ type: 'notice', text: textOf(error) }); // a failed retry shows in the strip
  } finally {
    if (host.run?.placeMessage) host.panel.webview.postMessage(host.run.placeMessage());
  }
  return true;
}

module.exports = { handlePlaceMessage, openElsewhere };
