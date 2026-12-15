'use strict';

const { makeDockKeyboard, escapeHtml } = require('./telegram-bridge.ts') as {
  makeDockKeyboard: (options?: { chatTitle?: string | null; isNewChat?: boolean; model?: string }) => unknown;
  escapeHtml: (text: unknown) => string;
};
const providers = require('./providers/index.ts') as {
  ids: () => string[];
};

interface InlineKeyboardButton {
  text: string;
  callback_data?: string;
  web_app?: { url: string };
}

interface TelegramCard {
  text: string;
  reply_markup: { inline_keyboard: InlineKeyboardButton[][] };
  parse_mode: 'HTML';
}

interface TelegramSendOpts {
  message_thread_id?: number;
  parse_mode?: string;
  reply_markup?: unknown;
  name?: string;
  icon_color?: number;
}

interface ApprovalTarget {
  respondToApproval: (actionId: string, approved: boolean) => unknown;
  respondToQuestion: (actionId: string, answers: Record<string, string | string[]>) => unknown;
}

interface ForwardRequestEvent {
  type: string;
  actionId: string;
  description?: string;
  command?: string;
  tool?: string;
  agent?: string;
  questions?: Array<{ id?: string; question?: string; options?: Array<{ label: string; description?: string }>; multiSelect?: boolean }>;
}

interface ForwardRequestContext {
  engine: { approvals: Map<string, unknown> };
  title: string;
  respond: (actionId: string, callback: (target: ApprovalTarget) => unknown) => unknown;
  threadId?: number | null;
}

interface IncomingMessageLike {
  message_thread_id?: number;
  reply_to_message?: {
    forum_topic_created?: { name?: string };
  };
}

type ReplyHandler = (text: string, opts?: TelegramSendOpts) => Promise<boolean> | unknown;

interface CallbackCtxLike {
  edit: (text: string, opts?: TelegramSendOpts) => Promise<boolean>;
  answer: (text?: string, opts?: TelegramSendOpts) => Promise<boolean>;
  reply: ReplyHandler;
}

interface TelegramBridgeLike {
  running?: boolean;
  isForum?: boolean;
  chatId: string | number;
  webhookPublicUrl?: string;
  editForumTopic: (threadId: number, options: { name?: string }) => Promise<boolean>;
  createForumTopic: (name: string, options?: { icon_color?: number }) => Promise<{ message_thread_id?: number } | null>;
  sendMessage: (text: string, options?: TelegramSendOpts) => Promise<boolean>;
  sendApprovalRequest: (
    text: string,
    taskId: string,
    respond: (id: string, approved: boolean) => Promise<unknown>,
    isPending: () => boolean,
    options?: TelegramSendOpts,
  ) => Promise<boolean>;
  sendQuestionRequest: (
    event: ForwardRequestEvent,
    respond: (answers: Record<string, string | string[]>) => unknown,
    isPending: () => boolean,
    title: string,
    options?: TelegramSendOpts,
  ) => Promise<boolean>;
  onCallback: (prefix: string, handler: (cb: unknown, data: string, ctx: CallbackCtxLike) => unknown) => void;
  onRawMessage: (handler: (text: string, message: IncomingMessageLike, reply: ReplyHandler) => unknown) => void;
  onCommand: (command: string, handler: (args: string[], reply: ReplyHandler, raw: string) => unknown) => void;
}

interface ChatSummaryLike {
  id: string;
  preview?: string;
  title?: string;
  state?: string;
  updatedAt?: string;
  telegramTopicId?: number;
  telegramChatId?: string | number;
}

interface RunLike {
  chat: ChatSummaryLike;
  turn?: { agent?: string } | null;
  starting?: boolean;
  state?: string;
  activeAssistantMessage?: { text?: string } | null;
  streamEngine?: { interrupt: () => void } | null;
  enqueue: (item: { text: string; modelId: string }) => void;
}

interface ManagerLike {
  listChats: () => ChatSummaryLike[];
  runs: Map<string, RunLike>;
  runFor: (id: string | null) => RunLike | null;
  deps?: { chatStore?: { save: (chat: ChatSummaryLike) => unknown } };
}

interface WatchdogLike {
  activeTaskId?: string | null;
  output?: string;
}

interface ScheduledTaskLike {
  id: string;
  model: string;
  status: string;
  dispatchTrigger?: string;
}

interface QueueLike {
  getQueue: () => Promise<ScheduledTaskLike[]>;
  dequeue: (taskId: string) => Promise<boolean>;
}

interface QuotaEntryLike {
  remaining?: number;
  label?: string;
  resetsAt?: number;
}

interface ModelEntryLike {
  id: string;
  agent: string;
}

interface ResolvedTargetLike {
  modelId?: string;
  agentId?: string;
}

interface BindTelegramControlsDeps {
  manager: ManagerLike;
  watchdog: WatchdogLike;
  queue: QueueLike;
  readQuotas: () => Promise<Record<string, QuotaEntryLike | undefined> | null | undefined>;
  models: ModelEntryLike[];
  resolveTarget: (name: string) => ResolvedTargetLike | null | undefined;
  notifyQueue: () => void;
}

const clip = (text: unknown, limit = 3500): string => String(text).slice(0, limit).replace(/[\uD800-\uDBFF]$/, '');

function makeBar(percent: number | null | undefined, length = 5): string {
  if (typeof percent !== 'number' || Number.isNaN(percent)) return '▱'.repeat(length);
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  const filled = Math.round((clamped / 100) * length);
  return '▰'.repeat(filled) + '▱'.repeat(length - filled);
}

function formatCompactReset(resetsAtSeconds: number | string | null | undefined, nowMs: number = Date.now()): string {
  const resetsAt = Number(resetsAtSeconds);
  if (!Number.isFinite(resetsAt) || resetsAt <= 0) return '';
  const remainingMinutes = Math.max(0, Math.ceil((resetsAt * 1000 - nowMs) / 60000));
  if (remainingMinutes === 0) return 'now';
  const days = Math.floor(remainingMinutes / 1440);
  const hours = Math.floor((remainingMinutes % 1440) / 60);
  const minutes = remainingMinutes % 60;
  if (days > 0) return `${days}d${hours > 0 ? `${hours}h` : ''}`;
  if (hours > 0) return `${hours}h${minutes > 0 ? `${minutes}m` : ''}`;
  return `${minutes}m`;
}

function timeAgo(isoString: string | null | undefined): string {
  if (!isoString) return '';
  const diffMs = Date.now() - Date.parse(isoString);
  if (Number.isNaN(diffMs)) return '';
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

/** Capture the engine's exact request, so reused IDs across chats/turns cannot approve other work. */
async function forwardRequest(
  bridge: TelegramBridgeLike | null | undefined,
  event: ForwardRequestEvent,
  { engine, title, respond, threadId }: ForwardRequestContext,
): Promise<boolean | undefined> {
  if (!bridge?.running || !['approval_required', 'question_required'].includes(event.type)) return;
  const pending = engine.approvals.get(event.actionId);
  if (!pending) return;
  const isPending = (): boolean => engine.approvals.get(event.actionId) === pending;
  const answer = (callback: (target: ApprovalTarget) => unknown): unknown => (isPending() ? respond(event.actionId, callback) : false);
  const options: TelegramSendOpts = threadId ? { message_thread_id: threadId } : {};
  if (event.type === 'approval_required') {
    const rawDesc = String(event.description || event.command || event.tool || 'Review the pending action.').trim();
    const isTruncated = rawDesc.length > 500;
    const warning = isTruncated
      ? `\n\n⚠️ <i>[TRUNCATED: ${rawDesc.length} chars total. Review full command in editor before approving.]</i>`
      : '';
    const agent = event.agent ? event.agent[0].toUpperCase() + event.agent.slice(1) : 'Agent';
    const text = `⚠️ <b>${escapeHtml(agent)} needs approval</b>\n📁 ${escapeHtml(title)}\n\n<pre>${escapeHtml(clip(rawDesc, 500))}</pre>${warning}`;
    options.parse_mode = 'HTML';
    if (bridge.isForum && threadId) {
      void bridge.editForumTopic(threadId, { name: `🟡 ${clip(title.split('(')[0].trim(), 26)}` }).catch(() => {});
    }
    return bridge.sendApprovalRequest(text, event.actionId,
      async (_id, approved) => {
        const res = await answer((target) => target.respondToApproval(event.actionId, approved));
        if (bridge.isForum && threadId) {
          void bridge.editForumTopic(threadId, { name: `🟢 ${clip(title.split('(')[0].trim(), 26)}` }).catch(() => {});
        }
        return res;
      }, isPending, options);
  }
  return bridge.sendQuestionRequest(event, (answers) => answer((target) => target.respondToQuestion(event.actionId, answers)), isPending, title, options);
}

function bindTelegramControls(
  bridge: TelegramBridgeLike,
  { manager, watchdog, queue, readQuotas, models, resolveTarget, notifyQueue }: BindTelegramControlsDeps,
): void {
  let selected: string | null = null;
  let selectedModel = 'codex';
  let isNewChat = false;
  const chats = (): ChatSummaryLike[] => manager.listChats();
  const initialChatId = String(bridge.chatId);
  const belongsToGroup = (chat: ChatSummaryLike): boolean => String(chat.telegramChatId || initialChatId) === String(bridge.chatId);

  const findChat = (id: string | null | undefined): ChatSummaryLike | null => {
    const all = chats();
    const exact = all.find((chat) => chat.id === id);
    if (exact) return exact;
    const idStr = String(id || '');
    const matches = idStr.length >= 6 ? all.filter((chat) => chat.id.startsWith(idStr)) : [];
    return matches.length === 1 ? matches[0] : null;
  };

  function getActiveChat(): ChatSummaryLike | null {
    return selected ? findChat(selected) : null;
  }

  function currentDock(): unknown {
    const cur = getActiveChat();
    return makeDockKeyboard({
      chatTitle: cur ? (cur.preview || cur.id) : null,
      isNewChat: isNewChat || !cur,
      model: selectedModel
    });
  }

  function formatDivider(title: string, subtitle = '', icon = '📁'): string {
    return `━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
      `${icon} <b>${title}</b>\n` +
      (subtitle ? `${subtitle}\n` : '') +
      `━━━━━━━━━━━━━━━━━━━━━━━━━━━━`;
  }

  async function buildCockpitCard(): Promise<TelegramCard> {
    let quotas: Record<string, QuotaEntryLike | undefined> = {};
    try { quotas = await readQuotas() || {}; } catch {}
    const agents = providers.ids();
    if (quotas.claudeOpus && typeof quotas.claudeOpus.remaining === 'number') agents.push('opus');
    const quotaLines = agents.map((agent) => {
      const q = quotas[agent];
      const pct = typeof q?.remaining === 'number' ? q.remaining : null;
      const bar = makeBar(pct, 5);
      const val = pct !== null ? `${pct}%` : q?.label || 'ready';
      const reset = formatCompactReset(q?.resetsAt);
      const resetStr = reset ? ` ⤾ ${reset}` : '';
      const name = agent === 'claude' ? 'Claude' : agent === 'codex' ? 'Codex ' : agent === 'opus' ? 'Opus  ' : 'Gemini';
      return `• ${name} : ${bar} ${val}${resetStr}`;
    }).join('\n');

    const runs = [...manager.runs.values()];
    const activeRun = runs.find((r) => r.turn || r.starting || r.state === 'running');
    const runningTaskId = watchdog.activeTaskId;

    let statusLine = '🟢 <b>Workstation:</b> Ready (All agents idle)';
    if (activeRun) {
      statusLine = `⚡ <b>Workstation:</b> Active turn in "${clip(activeRun.chat.title || activeRun.chat.id.slice(0, 8), 24)}"`;
    } else if (runningTaskId) {
      statusLine = `⚡ <b>Workstation:</b> Running scheduled task ${runningTaskId}`;
    }

    const currentChat = selected ? findChat(selected) : null;
    const chatTitle = currentChat ? (currentChat.preview || currentChat.id) : (chats()[0]?.preview || 'None (ready to prompt)');

    let queuedCount = 0;
    try {
      const allTasks = await queue.getQueue();
      queuedCount = allTasks.filter((t) => t.status === 'pending').length;
    } catch {}

    let projectsSection = '';
    const all = chats().slice(0, 5);
    if (bridge.isForum && all.length > 0) {
      const pLines = all.map((c) => {
        const threadId = belongsToGroup(c) ? c.telegramTopicId : null;
        const dot = c.state === 'running' ? '🟢' : c.state === 'waiting' ? '🟡' : '⚪';
        const tStr = threadId ? ` #${threadId}` : '';
        return `• ${dot} <i>${clip(c.preview || c.id, 24)}</i>${tStr}`;
      }).join('\n');
      projectsSection = `\n\n<b>📂 Project Topics</b>\n${pLines}`;
    }

    const text = `🖥️ <b>HOME WORKSTATION COCKPIT</b>\n${statusLine}\n\n` +
      `<b>📊 Quotas & Limits</b>\n<code>${quotaLines}</code>\n\n` +
      `<b>🎯 Remote Session</b>\n` +
      `• Active: <i>${clip(chatTitle, 35)}</i>\n` +
      `• Default Model: <b>${selectedModel.toUpperCase()}</b>\n` +
      `• Pending Tasks: ${queuedCount}` +
      projectsSection;

    const row2: InlineKeyboardButton[] = bridge.isForum
      ? [
          { text: '➕ New Topic', callback_data: 'topic:new' },
          { text: `⚙️ Model: ${selectedModel.toUpperCase()}`, callback_data: 'nav:models' }
        ]
      : [
          { text: '💬 Chats', callback_data: 'nav:chats' },
          { text: `⚙️ Model: ${selectedModel.toUpperCase()}`, callback_data: 'nav:models' }
        ];

    const inline_keyboard: InlineKeyboardButton[][] = [
      [
        { text: '🔄 Refresh', callback_data: 'nav:cockpit' },
        { text: '⚡ Active Task', callback_data: 'nav:active' }
      ],
      row2,
      [
        { text: '⏳ Task Queue', callback_data: 'nav:queue' },
        { text: '⏹ Stop Turn', callback_data: 'act:stop' }
      ]
    ];

    if (bridge.webhookPublicUrl) {
      inline_keyboard.push([
        { text: '📱 Open Liquid Glass Studio', web_app: { url: `${bridge.webhookPublicUrl}/app` } }
      ]);
    }

    return { text, reply_markup: { inline_keyboard }, parse_mode: 'HTML' };
  }

  async function buildActiveTaskCard(): Promise<TelegramCard> {
    const runs = [...manager.runs.values()];
    const activeRun = runs.find((r) => r.turn || r.starting || r.state === 'running');
    const taskId = watchdog.activeTaskId;

    if (!activeRun && !taskId) {
      const lastChat = selected ? findChat(selected) : chats()[0];
      const text = `⚪ <b>NO ACTIVE TASKS RUNNING</b>\n\n` +
        `All agents are idle. Your workstation is standing by.\n\n` +
        `• Active chat: <i>${clip(lastChat?.preview || 'None', 40)}</i>\n` +
        `• Default model: <b>${selectedModel.toUpperCase()}</b>\n\n` +
        `<i>Send any text message directly to start a turn.</i>`;
      return {
        text,
        reply_markup: {
          inline_keyboard: [
            [
              { text: '🔄 Refresh', callback_data: 'nav:active' },
              { text: '💬 Recent Chats', callback_data: 'nav:chats' }
            ],
            [
              { text: '⚙️ Switch Model', callback_data: 'nav:models' },
              { text: '‹ Back to Cockpit', callback_data: 'nav:cockpit' }
            ]
          ]
        },
        parse_mode: 'HTML'
      };
    }

    const title = activeRun ? (activeRun.chat.title || activeRun.chat.id) : `Scheduled task ${taskId}`;
    const agent = activeRun?.turn?.agent || 'Agent';
    const recentOutput = activeRun?.activeAssistantMessage?.text
      ? clip(activeRun.activeAssistantMessage.text.slice(-300))
      : watchdog.output ? clip(watchdog.output.slice(-300)) : 'Agent is executing...';

    const text = `⚡ <b>ACTIVE TASK IN PROGRESS</b>\n\n` +
      `📁 <b>Chat:</b> <i>${clip(title, 40)}</i>\n` +
      `🤖 <b>Agent:</b> ${agent}\n` +
      `🔄 <b>State:</b> Running turn\n\n` +
      `<b>Latest Output / Step:</b>\n<code>${recentOutput}</code>`;

    const stopTarget = activeRun ? activeRun.chat.id : 'watchdog';
    return {
      text,
      reply_markup: {
        inline_keyboard: [
          [
            { text: '🔄 Refresh Output', callback_data: 'nav:active' },
            { text: '⏹ Stop Task', callback_data: `act:stop:${stopTarget}` }
          ],
          [
            { text: '💬 View Chat', callback_data: `chat:select:${activeRun ? activeRun.chat.id : ''}` },
            { text: '‹ Back to Cockpit', callback_data: 'nav:cockpit' }
          ]
        ]
      },
      parse_mode: 'HTML'
    };
  }

  function buildChatsCard(): TelegramCard {
    const all = chats().slice(0, 6);
    if (!all.length) {
      return {
        text: `💬 <b>NO CHATS FOUND</b>\n\nSend any text message to start your first chat session!`,
        reply_markup: {
          inline_keyboard: [
            [{ text: '‹ Back to Cockpit', callback_data: 'nav:cockpit' }]
          ]
        },
        parse_mode: 'HTML'
      };
    }

    const lines = all.map((c, i) => {
      const isCur = c.id === selected;
      const statusIcon = c.state === 'running' ? '🟢' : c.state === 'waiting' ? '🟡' : '⚪';
      const curBadge = isCur ? ' <i>(selected)</i>' : '';
      const time = c.updatedAt ? ` • ${timeAgo(c.updatedAt)}` : '';
      return `${statusIcon} <b>${i + 1}. ${clip(c.preview || 'Chat', 28)}</b>${curBadge}\n   ID: <code>${c.id.slice(0, 8)}</code>${time}`;
    }).join('\n\n');

    const text = `💬 <b>RECENT CHATS</b>\nSelect a chat to inspect or resume:\n\n${lines}`;
    const buttons: InlineKeyboardButton[][] = all.map((c, i) => [{
      text: `${c.id === selected ? '• ' : ''}${i + 1}. ${clip(c.preview || 'Chat', 22)}`,
      callback_data: `chat:select:${c.id}`
    }]);

    buttons.push([
      { text: '➕ New Chat', callback_data: 'act:newchat' },
      { text: '‹ Back to Cockpit', callback_data: 'nav:cockpit' }
    ]);

    return { text, reply_markup: { inline_keyboard: buttons }, parse_mode: 'HTML' };
  }

  function buildFastChatSwitcherCard(): TelegramCard {
    const cur = getActiveChat();
    const curTitle = cur ? (cur.preview || cur.id) : 'None (Fresh Chat)';
    const text = `💬 <b>SELECT CHAT TARGET</b>\n\n` +
      `Currently active: <i>${clip(curTitle, 35)}</i>\n` +
      `Default model: <b>${selectedModel.toUpperCase()}</b>\n\n` +
      `Tap an action below to switch targets:`;

    const all = chats().slice(0, 5);
    const inline_keyboard: InlineKeyboardButton[][] = [
      [
        { text: isNewChat ? '✨ Active: Fresh New Chat' : '✨ Start Fresh Chat (Clean Slate)', callback_data: 'chat:new' }
      ]
    ];

    for (const c of all) {
      const isCur = !isNewChat && selected === c.id;
      const statusIcon = c.state === 'running' ? '🟢' : c.state === 'waiting' ? '🟡' : '⚪';
      inline_keyboard.push([
        {
          text: `${isCur ? '• ' : ''}${statusIcon} ${clip(c.preview || c.id, 24)}${isCur ? ' •' : ''}`,
          callback_data: `chat:use:${c.id}`
        }
      ]);
    }

    inline_keyboard.push([
      { text: '‹ Back to Cockpit', callback_data: 'nav:cockpit' }
    ]);

    return { text, reply_markup: { inline_keyboard }, parse_mode: 'HTML' };
  }

  function buildChatDetailsCard(chatId: string): TelegramCard {
    const chat = findChat(chatId);
    if (!chat) return buildChatsCard();
    const isCur = chat.id === selected;
    const run = manager.runs.get(chat.id);
    const state = run?.state || chat.state || 'idle';
    const statusIcon = state === 'running' ? '🟢 Running' : state === 'waiting' ? '🟡 Waiting approval' : '⚪ Idle';

    const text = `📁 <b>CHAT DETAILS</b>\n\n` +
      `<b>Title:</b> ${clip(chat.preview || 'Untitled', 40)}\n` +
      `<b>ID:</b> <code>${chat.id}</code>\n` +
      `<b>Status:</b> ${statusIcon}\n` +
      `<b>Selected for prompts:</b> ${isCur ? '✅ Yes' : 'No'}\n\n` +
      `<i>Type any message to prompt here, or tap 'Select for Prompts' below.</i>`;

    const buttons: InlineKeyboardButton[][] = [
      [
        { text: isCur ? '✅ Selected' : '⚡ Select for Prompts', callback_data: `chat:use:${chat.id}` },
        { text: '⏹ Stop Turn', callback_data: `act:stop:${chat.id}` }
      ],
      [
        { text: '‹ Back to Chats', callback_data: 'nav:chats' },
        { text: '‹ Cockpit', callback_data: 'nav:cockpit' }
      ]
    ];

    return { text, reply_markup: { inline_keyboard: buttons }, parse_mode: 'HTML' };
  }

  function buildModelsCard(): TelegramCard {
    const text = `⚙️ <b>MODEL SELECTOR</b>\n\n` +
      `Current active default: <b>${selectedModel.toUpperCase()}</b>\n\n` +
      `Tap any model below to change your default for direct prompts:`;

    const available = [
      { id: 'codex', label: 'Codex' },
      { id: 'claude', label: 'Claude Sonnet' },
      { id: 'gemini', label: 'Gemini 3.8 Flash' },
      { id: 'opus', label: 'Claude Opus 5.5' },
    ];

    const rows: InlineKeyboardButton[][] = [];
    for (let i = 0; i < available.length; i += 2) {
      const row: InlineKeyboardButton[] = [];
      const m1 = available[i];
      const m2 = available[i + 1];
      row.push({
        text: selectedModel === m1.id ? `• ${m1.label} •` : m1.label,
        callback_data: `model:set:${m1.id}`
      });
      if (m2) {
        row.push({
          text: selectedModel === m2.id ? `• ${m2.label} •` : m2.label,
          callback_data: `model:set:${m2.id}`
        });
      }
      rows.push(row);
    }
    rows.push([{ text: '‹ Back to Cockpit', callback_data: 'nav:cockpit' }]);

    return { text, reply_markup: { inline_keyboard: rows }, parse_mode: 'HTML' };
  }

  async function buildQueueCard(): Promise<TelegramCard> {
    let tasks: ScheduledTaskLike[] = [];
    try {
      tasks = (await queue.getQueue()).filter((t) => ['pending', 'dispatched', 'interrupted'].includes(t.status));
    } catch {}

    if (!tasks.length) {
      return {
        text: `⏳ <b>SCHEDULED TASKS</b>\n\nThe scheduler queue is currently empty.\n\nWorkstation watchdog is active.`,
        reply_markup: {
          inline_keyboard: [
            [{ text: '‹ Back to Cockpit', callback_data: 'nav:cockpit' }]
          ]
        },
        parse_mode: 'HTML'
      };
    }

    const lines = tasks.map((t, i) => {
      return `<b>${i + 1}. ${t.id}</b>\n• Model: ${t.model} • Status: ${t.status}\n• Trigger: ${t.dispatchTrigger || 'auto'}`;
    }).join('\n\n');

    const text = `⏳ <b>SCHEDULED TASKS (${tasks.length})</b>\n\n${lines}`;
    const buttons: InlineKeyboardButton[][] = tasks.slice(0, 4).map((t) => [{
      text: `❌ Cancel ${t.id.slice(0, 14)}`,
      callback_data: `queue:cancel:${t.id}`
    }]);
    buttons.push([{ text: '‹ Back to Cockpit', callback_data: 'nav:cockpit' }]);

    return { text, reply_markup: { inline_keyboard: buttons }, parse_mode: 'HTML' };
  }

  // Register interactive callback routes
  bridge.onCallback('nav', async (_cb, data, { edit }) => {
    const view = data.split(':')[1];
    if (view === 'cockpit') {
      const card = await buildCockpitCard();
      await edit(card.text, card);
    } else if (view === 'active') {
      const card = await buildActiveTaskCard();
      await edit(card.text, card);
    } else if (view === 'chats') {
      const card = buildChatsCard();
      await edit(card.text, card);
    } else if (view === 'models') {
      const card = buildModelsCard();
      await edit(card.text, card);
    } else if (view === 'queue') {
      const card = await buildQueueCard();
      await edit(card.text, card);
    }
  });

  bridge.onCallback('chat', async (_cb, data, { edit, answer, reply }) => {
    const parts = data.split(':');
    const action = parts[1];
    const id = parts[2];
    if (action === 'new') {
      isNewChat = true;
      selected = null;
      await answer('Switched to Fresh Chat mode');
      const divider = formatDivider(
        'NEW CHAT SESSION (Clean Slate)',
        `🤖 Model: ${selectedModel.toUpperCase()}\n💡 Type any message below to start a fresh workstation chat.`,
        '✨'
      );
      await reply(divider, { parse_mode: 'HTML', reply_markup: currentDock() });
      const card = buildFastChatSwitcherCard();
      await edit(card.text, card).catch(() => {});
      return;
    }
    if (action === 'use') {
      selected = id;
      isNewChat = false;
      const cur = findChat(id);
      const title = cur ? (cur.preview || cur.id) : id;
      await answer(`Selected ${clip(title, 20)}`);
      const divider = formatDivider(
        `CONNECTED TO: "${clip(title, 30)}"`,
        `🤖 Model: ${selectedModel.toUpperCase()}\n💡 Prompts you type now will continue this session.`,
        '📁'
      );
      await reply(divider, { parse_mode: 'HTML', reply_markup: currentDock() });
      const card = buildFastChatSwitcherCard();
      await edit(card.text, card).catch(() => {});
      return;
    }
    if (action === 'select') {
      const card = buildChatDetailsCard(id);
      await edit(card.text, card);
    }
  });

  bridge.onCallback('model', async (_cb, data, { edit, answer, reply }) => {
    const model = data.split(':')[2];
    if (model) {
      selectedModel = model;
      await answer(`Default switched to ${model.toUpperCase()}`);
      const cur = getActiveChat();
      const title = cur ? (cur.preview || cur.id) : 'Fresh Chat';
      const toast = `⚙️ <b>Default Model Changed</b>\nNow using <b>${model.toUpperCase()}</b> for <i>${clip(title, 25)}</i>.`;
      await reply(toast, { parse_mode: 'HTML', reply_markup: currentDock() });
      const card = buildModelsCard();
      await edit(card.text, card).catch(() => {});
    }
  });

  bridge.onCallback('act', async (_cb, data, { answer, edit }) => {
    const parts = data.split(':');
    const action = parts[1];
    const targetId = parts[2];
    if (action === 'stop') {
      const run = (targetId && manager.runs.get(targetId)) || (selected && manager.runs.get(selected)) || [...manager.runs.values()].find((r) => r.turn);
      if (run?.streamEngine) {
        run.streamEngine.interrupt();
        await answer('Stopped turn.');
      } else {
        await answer('No active turn running.');
      }
      const card = await buildCockpitCard();
      await edit(card.text, card);
    } else if (action === 'newchat') {
      const run = manager.runFor(null);
      if (run) {
        selected = run.chat.id;
        await answer('Created new chat!');
        const card = buildChatDetailsCard(selected);
        await edit(card.text, card);
      }
    }
  });

  bridge.onCallback('queue', async (_cb, data, { answer, edit }) => {
    const taskId = data.split(':')[2];
    if (taskId) {
      const removed = await queue.dequeue(taskId);
      notifyQueue();
      await answer(removed ? `Cancelled ${taskId}` : 'Task not found');
      const card = await buildQueueCard();
      await edit(card.text, card);
    }
  });

  bridge.onCallback('topic', async (_cb, data, { reply, answer }) => {
    const action = data.split(':')[1];
    if (action === 'new') {
      const allChats = chats();
      const title = `Project ${allChats.length + 1}`;
      const run = manager.runFor(null);
      if (run) {
        run.chat.title = title;
        if (manager.deps?.chatStore) manager.deps.chatStore.save(run.chat);
        selected = run.chat.id;
        let threadId: number | null = null;
        if (bridge.isForum) {
          const topic = await bridge.createForumTopic(`⚪ ${clip(title, 26)}`, { icon_color: 7322096 });
          if (topic?.message_thread_id) {
            threadId = topic.message_thread_id;
            run.chat.telegramTopicId = threadId;
            run.chat.telegramChatId = bridge.chatId;
            if (manager.deps?.chatStore) manager.deps.chatStore.save(run.chat);
            await bridge.sendMessage(
              `📁 <b>${clip(title, 35).toUpperCase()}</b>\n` +
              `🤖 Model: <b>${selectedModel.toUpperCase()}</b> • Workstation linked\n\n` +
              `<i>Type naturally in this thread. All diffs and tools stay here.</i>`,
              { parse_mode: 'HTML', message_thread_id: threadId }
            );
          }
        }
        await answer('Created new project topic!');
        await reply(
          `✨ <b>Created Project Topic:</b> <i>${title}</i>\n` +
          (threadId ? `Tap into the <b>${title}</b> topic to begin chatting.` : `Ready for prompts.`),
          { parse_mode: 'HTML' }
        );
      }
    }
  });

  // Direct conversational input & bottom dock dispatch
  bridge.onRawMessage(async (text, message, reply) => {
    const trimmed = text.trim();
    const threadId = message?.message_thread_id || null;

    // 0. FORUM TOPIC CONVERSATIONAL ROUTING
    if (bridge.isForum && threadId && threadId > 1) {
      const chatId = chats().find((c) => Number(c.telegramTopicId) === Number(threadId) && belongsToGroup(c))?.id;

      let run = chatId ? manager.runFor(chatId) : null;
      if (!run) {
        run = manager.runFor(null);
        if (!run) {
          await reply('Could not open a project topic session.');
          return;
        }
        run.chat.title = message.reply_to_message?.forum_topic_created?.name || `Project ${threadId}`;
        run.chat.telegramTopicId = threadId;
        run.chat.telegramChatId = bridge.chatId;
        if (manager.deps?.chatStore) manager.deps.chatStore.save(run.chat);
      }

      selected = run.chat.id;

      // In-topic quick controls
      if (/^(?:📊\s*)?cockpit$/i.test(trimmed)) {
        const card = await buildCockpitCard();
        await reply(card.text, card);
        return;
      }
      if (/^(?:⚙️\s*)?models?$/i.test(trimmed)) {
        const card = buildModelsCard();
        await reply(card.text, card);
        return;
      }
      if (/^(?:⏹\s*)?stop$/i.test(trimmed)) {
        if (run.streamEngine) {
          run.streamEngine.interrupt();
          await reply('⏹ Stopped turn.');
        } else {
          await reply('No turn running.');
        }
        return;
      }

      // Conversational prompt directly inside this project topic
      const target = resolveTarget(selectedModel) || resolveTarget('codex');
      const modelId = target?.modelId || models.find((m) => m.agent === target?.agentId)?.id || 'auto';
      const queued = Boolean(run.turn || run.starting);
      run.enqueue({ text: trimmed, modelId });

      // Update topic status to 🟢
      void bridge.editForumTopic(threadId, { name: `🟢 ${clip(run.chat.title || run.chat.id, 26)}` }).catch(() => {});

      const statusBadge = queued ? '⏳ Queued behind current turn' : '⚡ Executing turn';
      const confirmText = `${statusBadge}\n` +
        `<code>${clip(trimmed, 120)}</code>`;

      await reply(confirmText, {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [
              { text: '⏹ Stop Turn', callback_data: `act:stop:${run.chat.id}` },
              { text: '📊 Cockpit', callback_data: 'nav:cockpit' }
            ]
          ]
        }
      });
      return;
    }

    // 1. Cockpit Anchor
    if (/^(?:📊\s*)?cockpit$/i.test(trimmed)) {
      const card = await buildCockpitCard();
      await reply(card.text, card);
      return;
    }

    // 2. Chat Switcher Button (Dynamic match: 💬 ... or ➕ New Chat)
    if (/^(?:💬|➕|📁)/i.test(trimmed) || /^(?:chats?|new\s*chat)$/i.test(trimmed)) {
      const card = buildFastChatSwitcherCard();
      await reply(card.text, card);
      return;
    }

    // 3. Model Switcher Button (Dynamic match: 🤖 ... or 🧠 ... or ⚡ ... or 🎭 ...)
    if (/^(?:🤖|🧠|⚡|🎭|⚙️)/i.test(trimmed) || /^models?$/i.test(trimmed)) {
      const card = buildModelsCard();
      await reply(card.text, card);
      return;
    }

    // 4. Active Task Button (Backward compatibility)
    if (/^(?:⚡\s*)?active(?:\s*task)?$/i.test(trimmed)) {
      const card = await buildActiveTaskCard();
      await reply(card.text, card);
      return;
    }

    // 5. Direct Conversational Prompt (General topic or 1-on-1 private chat)
    let run: RunLike | null = null;
    if (isNewChat) {
      run = manager.runFor(null);
      if (run) {
        selected = run.chat.id;
        isNewChat = false;
      }
    } else {
      run = selected ? manager.runFor(selected) : null;
      if (!run) {
        const all = chats();
        if (all.length > 0) run = manager.runFor(all[0].id);
        if (!run) run = manager.runFor(null);
      }
    }

    if (!run) {
      await reply('Could not open a chat session. Tap ➕ New Chat to create one.', { reply_markup: currentDock() });
      return;
    }

    selected = run.chat.id;
    const target = resolveTarget(selectedModel) || resolveTarget('codex');
    const modelId = target?.modelId || models.find((m) => m.agent === target?.agentId)?.id || 'auto';
    const queued = Boolean(run.turn || run.starting);
    run.enqueue({ text: trimmed, modelId });

    const statusBadge = queued ? '⏳ Queued behind current turn' : '⚡ Dispatched to workstation';
    const confirmText = `${statusBadge}\n\n` +
      `📁 <b>Chat:</b> <i>${clip(run.chat.title || run.chat.id, 35)}</i>\n` +
      `🤖 <b>Model:</b> ${selectedModel.toUpperCase()}\n\n` +
      `<code>${clip(trimmed, 120)}</code>`;

    await reply(confirmText, {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [
            { text: '⏹ Stop', callback_data: `act:stop:${run.chat.id}` },
            { text: '⚡ Active Task', callback_data: 'nav:active' },
            { text: '📊 Cockpit', callback_data: 'nav:cockpit' }
          ]
        ]
      }
    });
  });

  // Standard slash commands
  bridge.onCommand('new', async (args, reply) => {
    const title = args.join(' ').trim() || `Project ${chats().length + 1}`;
    const run = manager.runFor(null);
    if (!run) {
      await reply('Could not create project session.');
      return;
    }
    run.chat.title = title;
    if (manager.deps?.chatStore) manager.deps.chatStore.save(run.chat);
    selected = run.chat.id;
    let threadId: number | null = null;
    if (bridge.isForum) {
      const topic = await bridge.createForumTopic(`⚪ ${clip(title, 26)}`, { icon_color: 7322096 });
      if (topic?.message_thread_id) {
        threadId = topic.message_thread_id;
        run.chat.telegramTopicId = threadId;
        run.chat.telegramChatId = bridge.chatId;
        if (manager.deps?.chatStore) manager.deps.chatStore.save(run.chat);
        await bridge.sendMessage(
          `📁 <b>${clip(title, 35).toUpperCase()}</b>\n` +
          `🤖 Model: <b>${selectedModel.toUpperCase()}</b> • Workstation linked\n\n` +
          `<i>Type naturally in this thread. All diffs and tools stay here.</i>`,
          { parse_mode: 'HTML', message_thread_id: threadId }
        );
      }
    }
    await reply(
      `✨ <b>Created Project Topic:</b> <i>${title}</i>\n` +
      (threadId ? `Tap into the <b>${title}</b> topic channel to chat.` : `Ready for prompts.`),
      { parse_mode: 'HTML' }
    );
  });

  bridge.onCommand('topics', async (_args, reply) => {
    const all = chats();
    if (!all.length) {
      await reply('No projects found. Use /new <title> to create one.');
      return;
    }
    const lines = all.map((c) => {
      const threadId = belongsToGroup(c) ? c.telegramTopicId : null;
      const statusIcon = c.state === 'running' ? '🟢' : c.state === 'waiting' ? '🟡' : '⚪';
      const topicStr = threadId ? ` [Topic #${threadId}]` : '';
      return `${statusIcon} <b>${clip(c.preview || c.id, 28)}</b>${topicStr}`;
    }).join('\n');
    await reply(`📁 <b>PROJECT TOPICS</b>\n\n${lines}`, { parse_mode: 'HTML' });
  });

  // Standard slash commands
  bridge.onCommand('models', (_args, reply) => {
    const card = buildModelsCard();
    reply(card.text, card);
  });
  bridge.onCommand('chats', (_args, reply) => {
    const card = buildChatsCard();
    reply(card.text, card);
  });
  bridge.onCommand('use', async ([id], reply) => {
    const chat = findChat(id);
    if (!chat) return reply('Chat not found or ID is ambiguous. Use /chats, then /use <chat ID>.');
    selected = chat.id;
    isNewChat = false;
    const divider = formatDivider(
      `CONNECTED TO: "${clip(chat.preview || chat.id, 30)}"`,
      `🤖 Model: ${selectedModel.toUpperCase()}\n💡 Prompts you type now will continue this session.`,
      '📁'
    );
    await reply(divider, { parse_mode: 'HTML', reply_markup: currentDock() });
  });
  bridge.onCommand('prompt', async (_args, reply, raw) => {
    const match = /^(\S+)\s+([\s\S]+)$/.exec(raw.trim());
    const target = match && resolveTarget(match[1]);
    if (!target || !match) return reply('Usage: /prompt <model> <message>. Use /models to see the available models.');
    const run = manager.runFor(selected);
    if (!run) { selected = null; return reply('That chat was deleted. Send your prompt again to start a new chat.'); }
    selected = run.chat.id;
    const queued = Boolean(run.turn || run.starting);
    run.enqueue({ text: match[2], modelId: target.modelId || models.find((m) => m.agent === target.agentId)?.id || 'auto' });
    await reply(`${queued ? 'Queued behind the current turn' : 'Sent'} to ${match[1]}.\nChat: ${selected}`);
  });
  bridge.onCommand('stop', async (_args, reply) => {
    const run = selected ? manager.runs.get(selected) : undefined;
    if (!run?.turn) return reply('No running turn is selected. Use /chats and /use <chat ID>.');
    run.streamEngine?.interrupt();
    await reply('Stopped the selected chat.');
  });
  bridge.onCommand('status', async (_args, reply) => {
    const card = await buildCockpitCard();
    await reply(card.text, card);
  });
  bridge.onCommand('cockpit', async (_args, reply) => {
    const card = await buildCockpitCard();
    await reply(card.text, card);
  });
  bridge.onCommand('active', async (_args, reply) => {
    const card = await buildActiveTaskCard();
    await reply(card.text, card);
  });
  bridge.onCommand('queue', async (_args, reply) => {
    const card = await buildQueueCard();
    await reply(card.text, card);
  });
  bridge.onCommand('cancel', async ([id], reply) => {
    if (!id) return reply('Usage: /cancel <task ID>. Use /queue to see IDs.');
    if (id === watchdog.activeTaskId) return reply('That scheduled task is already running. Stop it in the editor.');
    const removed = await queue.dequeue(id);
    notifyQueue();
    await reply(removed ? `Cancelled ${id}.` : 'Task not found.');
  });
}

module.exports = { forwardRequest, bindTelegramControls };
