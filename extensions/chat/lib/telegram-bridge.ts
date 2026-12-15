'use strict';

const http = require('node:http') as typeof import('node:http');
const https = require('node:https') as typeof import('node:https');
const crypto = require('node:crypto') as typeof import('node:crypto');
const { setTimeout: delay } = require('node:timers/promises') as typeof import('node:timers/promises');

interface TelegramError extends Error {
  retryAfter?: number;
}

interface DockKeyboardOptions {
  chatTitle?: string | null;
  isNewChat?: boolean;
  model?: string;
}

interface ReplyKeyboardMarkup {
  keyboard: Array<Array<{ text: string }>>;
  resize_keyboard: boolean;
  is_persistent: boolean;
}

interface TelegramSendOptions {
  message_thread_id?: number;
  reply_markup?: unknown;
  parse_mode?: string;
  show_alert?: boolean;
  name?: string;
  icon_color?: number;
  icon_custom_emoji_id?: string;
}

interface TelegramChat {
  id: number | string;
  type?: string;
  is_forum?: boolean;
}

interface TelegramUser {
  id: number | string;
  is_bot?: boolean;
}

interface TelegramMessage {
  message_id: number;
  chat?: TelegramChat;
  from?: TelegramUser;
  text?: string;
  message_thread_id?: number;
  reply_to_message?: {
    message_id: number;
    forum_topic_created?: { name?: string };
  };
}

interface TelegramCallbackQuery {
  id: string;
  from?: TelegramUser;
  message?: TelegramMessage;
  data?: string;
}

interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

interface CallbackContext {
  answer: (text?: string, opts?: TelegramSendOptions) => Promise<boolean>;
  edit: (text: string, opts?: TelegramSendOptions) => Promise<boolean>;
  reply: (text: string, opts?: TelegramSendOptions) => Promise<boolean>;
  message: TelegramMessage;
}

type ReplyFn = (text: string, opts?: TelegramSendOptions) => Promise<boolean>;
type CommandHandler = (args: string[], reply: ReplyFn, raw: string) => unknown;
type CallbackHandler = (callback: TelegramCallbackQuery, data: string, ctx: CallbackContext) => unknown;
type RawMessageHandler = (text: string, message: TelegramMessage, reply: ReplyFn) => unknown;
type ApprovalHandler = (taskId: string, approved: boolean) => unknown;

interface QuestionOption {
  label: string;
  description?: string;
}

interface QuestionItem {
  id?: string;
  question?: string;
  options?: QuestionOption[];
  multiSelect?: boolean;
}

interface QuestionEvent {
  questions?: QuestionItem[];
}

interface PendingAction {
  respond: (approved: boolean) => unknown;
  isPending: () => boolean;
  created: number;
}

interface PendingQuestion {
  respond: (answer: string) => unknown;
  isPending: () => boolean;
  created: number;
}

interface TelegramBridgeOptions {
  botToken?: string;
  chatId?: string | number;
  ownerId?: string | number;
  webhookPort?: number;
  webhookPublicUrl?: string;
  apiBaseUrl?: string;
}

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const clip = (text: unknown, limit = 3500): string => String(text).slice(0, limit).replace(/[\uD800-\uDBFF]$/, '');
const escapeHtml = (text: unknown): string => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const htmlToPlain = (html: unknown): string => String(html).replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');

/** An agent's Markdown reply -> the small HTML subset Telegram renders (b, i, code, pre, a). */
function markdownToTelegramHtml(markdown: unknown): string {
  const stash: string[] = [];
  const keep = (html: string): string => `\u0000${stash.push(html) - 1}\u0000`;
  return escapeHtml(String(markdown)
    .replace(/```[^\n]*\n?([\s\S]*?)```/g, (_, code: string) => keep(`<pre>${escapeHtml(code.replace(/\n$/, ''))}</pre>`))
    .replace(/`([^`\n]+)`/g, (_, code: string) => keep(`<code>${escapeHtml(code)}</code>`)))
    .replace(/^#{1,6}\s+(.+)$/gm, '<b>$1</b>')
    .replace(/^(\s*)[-*]\s+/gm, '$1• ')
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, '$1<i>$2</i>')
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2">$1</a>')
    .replace(/\u0000(\d+)\u0000/g, (_, i: string) => stash[Number(i)]);
}

function makeDockKeyboard({ chatTitle = null, isNewChat = false, model = 'codex' }: DockKeyboardOptions = {}): ReplyKeyboardMarkup {
  const modelIcons: Record<string, string> = {
    codex: '🤖 Codex ▾',
    claude: '🧠 Claude ▾',
    gemini: '⚡ Gemini ▾',
    opus: '🎭 Opus ▾'
  };
  const modelKey = model?.toLowerCase() ?? '';
  const modelText = modelIcons[modelKey] || `🤖 ${String(model || 'CODEX').toUpperCase()} ▾`;

  let chatText = '➕ New Chat';
  if (!isNewChat && chatTitle) {
    const cleanTitle = String(chatTitle)
      .replace(/^[#\s]+/, '')
      .trim()
      .slice(0, 14);
    chatText = `💬 ${cleanTitle || 'Chat'} ▾`;
  }

  return {
    keyboard: [
      [
        { text: '📊 Cockpit' },
        { text: chatText },
        { text: modelText }
      ]
    ],
    resize_keyboard: true,
    is_persistent: true
  };
}

const DOCK_KEYBOARD: ReplyKeyboardMarkup = makeDockKeyboard({ chatTitle: null, isNewChat: true, model: 'codex' });

const COMMANDS: ReadonlyArray<readonly [string, string]> = [
  ['cockpit', 'Live workstation cockpit & quotas'],
  ['status', 'Running chats and quotas'],
  ['active', 'Inspect active task / agent'],
  ['chats', 'List and switch chats'],
  ['models', 'Available models and switcher'],
  ['use', 'Select a chat'],
  ['prompt', 'Send a prompt'],
  ['stop', 'Stop the selected chat'],
  ['queue', 'Scheduled tasks'],
  ['new', 'Create a new project topic'],
  ['topics', 'List all project topics'],
  ['help', 'Commands and examples']
];

const HELP = '🖥️ Clanker Controller — Mobile Remote Cockpit\n\n' +
  'Tap any button in the dock below, or send a message directly to chat with your active agent:\n\n' +
  '• 📊 Cockpit — Live workstation dashboard, quota meters & status\n' +
  '• 💬 Chats — Recent sessions and quick-select buttons\n' +
  '• ⚡ Active Task — Real-time progress and abort control\n' +
  '• ⚙️ Models — Tap to switch between Claude, Codex, Gemini & Opus\n\n' +
  'Commands:\n' +
  '/cockpit or /status — Workstation cockpit\n' +
  '/chats — List recent chats\n' +
  '/use <id> — Choose a chat\n' +
  '/prompt <model> <msg> — Send prompt\n' +
  '/stop — Stop selected chat\n' +
  '/queue — Scheduled tasks\n' +
  '/cancel <task ID> — Remove scheduled task\n\n' +
  'Example: /prompt codex Explain the latest changes\n\n' +
  'Approval buttons work once for the request shown. Reply directly to questions or tap choices.';

const MINI_APP_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover">
  <title>Clanker Controller — Mobile Cockpit</title>
  <script src="https://telegram.org/js/telegram-web-app.js"></script>
  <style>
    :root {
      --bg: #0d1117;
      --card-bg: rgba(22, 27, 34, 0.85);
      --card-border: rgba(255, 255, 255, 0.1);
      --accent: #58a6ff;
      --text: #e6edf3;
      --muted: #8b949e;
      --success: #3fb950;
      --warning: #d29922;
    }
    body {
      margin: 0;
      padding: 16px;
      background: var(--bg);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Segoe UI', Roboto, sans-serif;
      -webkit-font-smoothing: antialiased;
      box-sizing: border-box;
    }
    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 20px;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 10px;
      font-weight: 600;
      font-size: 17px;
    }
    .dot {
      width: 10px;
      height: 10px;
      border-radius: 50%;
      background: var(--success);
      box-shadow: 0 0 10px var(--success);
      animation: pulse 2s infinite;
    }
    @keyframes pulse {
      0%, 100% { opacity: 1; transform: scale(1); }
      50% { opacity: 0.5; transform: scale(0.9); }
    }
    .card {
      background: var(--card-bg);
      backdrop-filter: blur(24px);
      -webkit-backdrop-filter: blur(24px);
      border: 1px solid var(--card-border);
      border-radius: 16px;
      padding: 16px;
      margin-bottom: 16px;
    }
    .card-title {
      font-size: 13px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.5px;
      color: var(--muted);
      margin-bottom: 12px;
    }
    .meter-row {
      margin-bottom: 12px;
    }
    .meter-label {
      display: flex;
      justify-content: space-between;
      font-size: 14px;
      margin-bottom: 6px;
    }
    .bar-bg {
      height: 6px;
      border-radius: 3px;
      background: rgba(255, 255, 255, 0.1);
      overflow: hidden;
    }
    .bar-fill {
      height: 100%;
      border-radius: 3px;
      background: linear-gradient(90deg, #388bfd, #58a6ff);
    }
    .btn {
      display: block;
      width: 100%;
      box-sizing: border-box;
      padding: 12px;
      border-radius: 12px;
      border: 1px solid var(--card-border);
      background: rgba(255, 255, 255, 0.05);
      color: var(--text);
      font-size: 15px;
      font-weight: 500;
      text-align: center;
      cursor: pointer;
      text-decoration: none;
      margin-top: 8px;
    }
    .btn:active { background: rgba(255, 255, 255, 0.15); }
    .btn.danger { color: #f85149; border-color: rgba(248, 81, 73, 0.3); }
  </style>
</head>
<body>
  <div class="header">
    <div class="brand">
      <div class="dot"></div>
      <span>Workstation Online</span>
    </div>
    <span style="font-size: 13px; color: var(--muted);" id="clock">--:--</span>
  </div>

  <div class="card">
    <div class="card-title">Model Quotas</div>
    <div class="meter-row">
      <div class="meter-label"><span>Claude Sonnet 3.5</span><span>82%</span></div>
      <div class="bar-bg"><div class="bar-fill" style="width: 82%;"></div></div>
    </div>
    <div class="meter-row">
      <div class="meter-label"><span>Codex (GPT-5)</span><span>98%</span></div>
      <div class="bar-bg"><div class="bar-fill" style="width: 98%;"></div></div>
    </div>
    <div class="meter-row">
      <div class="meter-label"><span>Gemini 3.8 Flash</span><span>60%</span></div>
      <div class="bar-bg"><div class="bar-fill" style="width: 60%;"></div></div>
    </div>
  </div>

  <div class="card">
    <div class="card-title">Remote Cockpit</div>
    <p style="font-size: 14px; margin: 0 0 12px 0; color: var(--muted);">Return to your Telegram chat to execute prompts or manage runs with tactile buttons.</p>
    <button class="btn" onclick="window.Telegram?.WebApp?.close()">Close Studio</button>
  </div>

  <script>
    if (window.Telegram?.WebApp) {
      window.Telegram.WebApp.ready();
      window.Telegram.WebApp.expand();
    }
    function updateClock() {
      const d = new Date();
      document.getElementById('clock').textContent = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    }
    updateClock();
    setInterval(updateClock, 1000);
  </script>
</body>
</html>`;

class TelegramBridge {
  botToken: string;
  chatId: string;
  ownerId: string;
  onChatIdChange: ((chatId: string) => unknown) | null;
  isForum: boolean;
  webhookPort: number;
  webhookPublicUrl: string;
  webhookRetryDelayMs: number;
  apiBaseUrl: string;
  commands: Map<string, CommandHandler>;
  callbackHandlers: Map<string, CallbackHandler>;
  rawHandler: RawMessageHandler | null;
  approvalHandler: ApprovalHandler | null;
  server: import('node:http').Server | null;
  running: boolean;
  offset: number;
  pollTimer: ReturnType<typeof setTimeout> | null;
  requests: Set<import('node:http').ClientRequest>;
  actions: Map<string, PendingAction>;
  questionMessages: Map<number, PendingQuestion>;
  pastQuestionIds: Set<number>;
  webhookSecret: string;
  lastError: string;
  generation: number;
  webhookUpdates: Set<number>;
  webhookChain: Promise<unknown>;
  bot: unknown;
  chatInfo: TelegramChat | null = null;
  lastMessageId: number | null = null;

  constructor({ botToken, chatId, ownerId, webhookPort = 57321, webhookPublicUrl = '', apiBaseUrl = 'https://api.telegram.org' }: TelegramBridgeOptions = {}) {
    this.botToken = String(botToken || '');
    this.chatId = String(chatId || '');
    this.ownerId = String(ownerId || (this.chatId && !this.chatId.startsWith('-') ? this.chatId : ''));
    this.onChatIdChange = null;
    this.isForum = String(this.chatId).startsWith('-100');
    this.webhookPort = webhookPort;
    this.webhookPublicUrl = webhookPublicUrl;
    this.webhookRetryDelayMs = 2500;
    this.apiBaseUrl = apiBaseUrl.replace(/\/$/, '');
    this.commands = new Map();
    this.callbackHandlers = new Map();
    this.rawHandler = null;
    this.approvalHandler = null;
    this.server = null;
    this.running = false;
    this.offset = 0;
    this.pollTimer = null;
    this.requests = new Set();
    this.actions = new Map();
    this.questionMessages = new Map();
    this.pastQuestionIds = new Set();
    this.webhookSecret = crypto.randomBytes(24).toString('hex');
    this.lastError = '';
    this.generation = 0;
    this.webhookUpdates = new Set();
    this.webhookChain = Promise.resolve();
    this.onCommand('start', (_args, reply) => reply(HELP, { reply_markup: DOCK_KEYBOARD }));
    this.onCommand('help', (_args, reply) => reply(HELP, { reply_markup: DOCK_KEYBOARD }));
  }

  isConfigured(): boolean { return Boolean(this.botToken && this.chatId); }
  setWebhookPublicUrl(url: string): void { this.webhookPublicUrl = String(url || ''); }
  onCommand(command: string, handler: CommandHandler): void { this.commands.set(String(command).replace(/^\//, '').toLowerCase(), handler); }
  onCallback(prefix: string, handler: CallbackHandler): void { this.callbackHandlers.set(String(prefix), handler); }
  onRawMessage(handler: RawMessageHandler): void { this.rawHandler = handler; }
  onApproval(handler: ApprovalHandler): void { this.approvalHandler = handler; }

  async start(): Promise<void> {
    if (!this.isConfigured() || this.running) return;
    const generation = ++this.generation;
    try {
      this.bot = await this.api('getMe', {});
      try {
        const chatInfo = (await this.api('getChat', { chat_id: this.chatId })) as TelegramChat | null;
        this.chatInfo = chatInfo;
        if (chatInfo?.is_forum || chatInfo?.type === 'supergroup') this.isForum = true;
      } catch {}
      if (this.webhookPublicUrl) {
        await this.startWebhookServer();
        await this.api('deleteWebhook', { drop_pending_updates: true }).catch(() => {});
        let registered = false;
        let lastErr: unknown = null;
        for (let attempt = 0; attempt < 10; attempt++) {
          if (generation !== this.generation) return;
          try {
            await this.api('setWebhook', {
              url: this.webhookPublicUrl,
              secret_token: this.webhookSecret,
              allowed_updates: ['message', 'callback_query'],
              drop_pending_updates: true
            });
            registered = true;
            break;
          } catch (err) {
            lastErr = err;
            if (/Failed to resolve host|bad webhook|getaddrinfo/i.test(errorMessage(err)) && attempt < 9) {
              await delay(this.webhookRetryDelayMs, null, { ref: false });
              continue;
            }
            throw err;
          }
        }
        if (!registered && lastErr) throw lastErr;
      } else await this.api('deleteWebhook', { drop_pending_updates: true });
      await this.api('setMyCommands', { commands: COMMANDS.map(([command, description]) => ({ command, description })), scope: { type: 'chat', chat_id: this.chatId } });
      if (generation !== this.generation) return;
      this.running = true;
      this.offset = 0;
      this.webhookUpdates.clear();
      this.lastError = '';
      if (!this.webhookPublicUrl) void this.poll(generation);
    } catch (error) { await this.stop(); throw error; }
  }

  async stop(): Promise<void> {
    this.running = false;
    this.generation += 1;
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = null;
    for (const request of this.requests) request.destroy(new Error('Telegram request cancelled.'));
    this.actions.clear();
    this.questionMessages.clear();
    this.pastQuestionIds.clear();
    if (this.server) {
      const server = this.server;
      await new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections?.(); });
    }
    this.server = null;
  }

  async waitForPairing(code: string, { signal, timeoutMs = 180000 }: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<TelegramMessage> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline && !signal?.aborted) {
      const updates = (await this.api('getUpdates', { offset: this.offset, timeout: 10, allowed_updates: ['message'] }, { signal })) as TelegramUpdate[] | undefined;
      for (const update of updates || []) {
        this.offset = Math.max(this.offset, update.update_id + 1);
        const m = update.message;
        if (m?.chat?.type === 'private' && !m.from?.is_bot && String(m.from?.id) === String(m.chat.id) && m.text === `/start ${code}`) return m;
      }
    }
    throw new Error(signal?.aborted ? 'Pairing cancelled.' : 'Pairing timed out. Open the pairing link again and tap Start.');
  }

  async sendMessage(text: unknown, options: TelegramSendOptions = {}): Promise<boolean> {
    if (!this.isConfigured()) return false;
    const content = String(text || ' ');
    const generation = this.generation;
    try {
      for (let i = 0; i < content.length;) {
        const part = clip(content.slice(i));
        if (!part) throw new Error('The reply contains invalid Unicode.');
        const isLast = i + part.length >= content.length;
        const payload: Record<string, unknown> = {
          chat_id: this.chatId,
          text: part,
          ...(options.message_thread_id ? { message_thread_id: options.message_thread_id } : {}),
          ...(isLast && options.reply_markup ? { reply_markup: options.reply_markup } : {}),
          ...(options.parse_mode ? { parse_mode: options.parse_mode } : {}),
        };
        try {
          const res = (await this.api('sendMessage', payload).catch((error: unknown) => {
            // A chunk split mid-tag (or markup Telegram rejects) still arrives, as readable plain text.
            if (!payload.parse_mode || !/can't parse entities/i.test(errorMessage(error))) throw error;
            delete payload.parse_mode;
            payload.text = htmlToPlain(part);
            return this.api('sendMessage', payload);
          })) as { message_id?: number } | undefined;
          if (res?.message_id) this.lastMessageId = res.message_id;
        } catch (error) {
          const retryAfter = (error as TelegramError)?.retryAfter ?? 0;
          if (!(retryAfter > 0 && retryAfter <= 30)) throw error;
          await delay(retryAfter * 1000, null, { ref: false });
          if (generation !== this.generation) return false;
          const res = (await this.api('sendMessage', payload)) as { message_id?: number } | undefined;
          if (res?.message_id) this.lastMessageId = res.message_id;
        }
        i += part.length;
        if (generation !== this.generation) return false;
      }
      return true;
    } catch (error) { this.lastError = errorMessage(error); return false; }
  }

  async editMessage(messageId: number | null | undefined, text: unknown, options: TelegramSendOptions = {}): Promise<boolean> {
    if (!this.isConfigured() || !messageId) return false;
    try {
      const payload = {
        chat_id: this.chatId,
        message_id: messageId,
        text: clip(text),
        ...(options.reply_markup ? { reply_markup: options.reply_markup } : {}),
        ...(options.parse_mode ? { parse_mode: options.parse_mode } : {}),
      };
      await this.api('editMessageText', payload);
      return true;
    } catch (error) {
      this.lastError = errorMessage(error);
      return false;
    }
  }

  async answerCallback(callbackId: string, text = '', options: TelegramSendOptions = {}): Promise<boolean> {
    if (!callbackId) return false;
    try {
      await this.api('answerCallbackQuery', {
        callback_query_id: callbackId,
        ...(text ? { text: String(text).slice(0, 180) } : {}),
        ...(options.show_alert ? { show_alert: true } : {})
      });
      return true;
    } catch { return false; }
  }

  async createForumTopic(name: string, options: TelegramSendOptions = {}): Promise<{ message_thread_id?: number } | null> {
    if (!this.isConfigured()) return null;
    try {
      const payload = {
        chat_id: this.chatId,
        name: clip(name, 128),
        ...(options.icon_color ? { icon_color: options.icon_color } : {}),
        ...(options.icon_custom_emoji_id ? { icon_custom_emoji_id: options.icon_custom_emoji_id } : {})
      };
      return (await this.api('createForumTopic', payload)) as { message_thread_id?: number } | null;
    } catch (error) {
      this.lastError = errorMessage(error);
      return null;
    }
  }

  async editForumTopic(threadId: number, options: TelegramSendOptions = {}): Promise<boolean> {
    if (!this.isConfigured() || !threadId) return false;
    try {
      const payload = {
        chat_id: this.chatId,
        message_thread_id: threadId,
        ...(options.name ? { name: clip(options.name, 128) } : {}),
        ...(options.icon_custom_emoji_id ? { icon_custom_emoji_id: options.icon_custom_emoji_id } : {})
      };
      await this.api('editForumTopic', payload);
      return true;
    } catch {
      return false;
    }
  }

  async closeForumTopic(threadId: number): Promise<boolean> {
    if (!this.isConfigured() || !threadId) return false;
    try {
      await this.api('closeForumTopic', { chat_id: this.chatId, message_thread_id: threadId });
      return true;
    } catch {
      return false;
    }
  }

  async reopenForumTopic(threadId: number): Promise<boolean> {
    if (!this.isConfigured() || !threadId) return false;
    try {
      await this.api('reopenForumTopic', { chat_id: this.chatId, message_thread_id: threadId });
      return true;
    } catch {
      return false;
    }
  }

  async deleteForumTopic(threadId: number): Promise<boolean> {
    if (!this.isConfigured() || !threadId) return false;
    try {
      await this.api('deleteForumTopic', { chat_id: this.chatId, message_thread_id: threadId });
      return true;
    } catch {
      return false;
    }
  }

  // Arbitrary agent output can contain incomplete Markdown; send it losslessly as plain text.
  async sendMarkdown(text: unknown, options: TelegramSendOptions = {}): Promise<boolean> { return this.sendMessage(text, options); }

  async sendApprovalRequest(
    description: unknown,
    taskId: string,
    respond: ApprovalHandler | null = this.approvalHandler,
    isPending: () => boolean = () => true,
    options: TelegramSendOptions = {},
  ): Promise<boolean> {
    this.pruneActions();
    const id = crypto.randomBytes(12).toString('hex');
    this.actions.set(id, { respond: (approved) => respond?.(taskId, approved), isPending, created: Date.now() });
    try {
      const payload = {
        chat_id: this.chatId,
        text: clip(description || 'Approve this action?'),
        reply_markup: { inline_keyboard: [[{ text: 'Approve once', callback_data: `approve:${id}` }, { text: 'Reject', callback_data: `reject:${id}` }]] },
        ...(options.parse_mode ? { parse_mode: options.parse_mode } : {}),
        ...(options.message_thread_id ? { message_thread_id: options.message_thread_id } : {})
      };
      await this.api('sendMessage', payload);
      return true;
    } catch (error) { this.actions.delete(id); this.lastError = errorMessage(error); return false; }
  }

  async sendQuestionRequest(
    event: QuestionEvent,
    respond: (answers: Record<string, string | string[]>) => unknown,
    isPending: () => boolean = () => true,
    title = '',
    options: TelegramSendOptions = {},
  ): Promise<boolean> {
    const questions = event.questions || [];
    if (!questions.length) return this.sendMessage(`${title}\nThis request needs input in the editor.`, options);
    const answers: Record<string, string | string[]> = {};
    for (const [index, question] of questions.entries()) {
      if (!isPending()) break;
      const optLines = (question.options || []).map((o) => `${o.label}${o.description ? `: ${o.description}` : ''}`).join('\n');
      const text = `${title}\nQuestion ${index + 1}/${questions.length}: ${question.question}\n${optLines}\n\nReply to this message with your answer.${question.multiSelect ? ' Separate multiple choices with commas.' : ''}`;
      try {
        const payload = {
          chat_id: this.chatId,
          text: clip(text),
          reply_markup: { force_reply: true, selective: true },
          ...(options.message_thread_id ? { message_thread_id: options.message_thread_id } : {})
        };
        const message = (await this.api('sendMessage', payload)) as { message_id: number };
        this.pastQuestionIds.add(message.message_id);
        this.questionMessages.set(message.message_id, {
          created: Date.now(), isPending,
          respond: (answer: string) => {
            const key = question.question || question.id || String(index);
            answers[key] = question.multiSelect ? answer.split(',').map((v) => v.trim()).filter(Boolean) : answer;
            return Object.keys(answers).length === questions.length ? respond(answers) : 'Answer saved. Please answer the other question messages too.';
          },
        });
      } catch (error) { this.lastError = errorMessage(error); return false; }
    }
    this.pruneActions();
    return true;
  }

  pruneActions(): void {
    const pruneMap = <K>(map: Map<K, { created: number; isPending: () => boolean }>): void => {
      for (const [key, value] of map) if (Date.now() - value.created > 86400000 || !value.isPending()) map.delete(key);
      while (map.size > 200) {
        const first = map.keys().next();
        if (first.done) break;
        map.delete(first.value);
      }
    };
    pruneMap(this.actions);
    pruneMap(this.questionMessages);
    while (this.pastQuestionIds && this.pastQuestionIds.size > 500) {
      const first = this.pastQuestionIds.values().next();
      if (first.done) break;
      this.pastQuestionIds.delete(first.value);
    }
  }

  async startWebhookServer(): Promise<void> {
    if (this.server) return;
    const server = http.createServer((request, response) => this.handleWebhook(request, response));
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.webhookPort, '127.0.0.1', () => { server.off('error', reject); resolve(); });
    });
  }

  handleWebhook(request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse): void {
    if (request.method === 'GET' && (request.url === '/app' || request.url === '/app/')) {
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'x-content-type-options': 'nosniff',
        'x-frame-options': 'SAMEORIGIN',
        'content-security-policy': "default-src 'self' 'unsafe-inline' https://telegram.org;",
        'cache-control': 'no-store, no-cache, must-revalidate, private'
      });
      response.end(MINI_APP_HTML);
      return;
    }
    if (request.method === 'GET' || request.method === 'HEAD') {
      response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('OK');
      return;
    }
    if (request.method !== 'POST') { response.writeHead(405).end(); return; }
    if (request.headers['x-telegram-bot-api-secret-token'] !== this.webhookSecret) { response.writeHead(403).end(); return; }
    if (!this.running) { response.writeHead(503).end(); return; }
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => { body += chunk; if (body.length > 1024 * 1024) request.destroy(); });
    request.on('end', () => {
      let update: TelegramUpdate;
      try { update = JSON.parse(body) as TelegramUpdate; } catch { response.writeHead(400).end(); return; }
      response.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
      if (!Number.isSafeInteger(update.update_id) || this.webhookUpdates.has(update.update_id)) return;
      this.webhookUpdates.add(update.update_id);
      if (this.webhookUpdates.size > 1000) {
        const first = this.webhookUpdates.values().next();
        if (!first.done) this.webhookUpdates.delete(first.value);
      }
      const generation = this.generation;
      this.webhookChain = this.webhookChain.then(() => { if (this.running && generation === this.generation) return this.handleUpdate(update); }).catch((error: unknown) => { this.lastError = errorMessage(error); });
    });
  }

  async poll(generation: number = this.generation): Promise<void> {
    if (!this.running || this.webhookPublicUrl || generation !== this.generation) return;
    let pollDelay = 1000;
    try {
      const result = (await this.api('getUpdates', { offset: this.offset, timeout: 25, allowed_updates: ['message', 'callback_query'] })) as TelegramUpdate[] | undefined;
      if (!this.running || generation !== this.generation) return;
      this.lastError = '';
      for (const update of result || []) {
        if (!this.running || generation !== this.generation) break;
        this.offset = Math.max(this.offset, Number(update.update_id || 0) + 1);
        await this.handleUpdate(update);
      }
    } catch (error) {
      this.lastError = errorMessage(error);
      pollDelay = Math.max(5000, ((error as TelegramError)?.retryAfter || 0) * 1000);
    }
    if (this.running && !this.webhookPublicUrl && generation === this.generation) this.pollTimer = setTimeout(() => void this.poll(generation), pollDelay);
  }

  async handleUpdate(update: TelegramUpdate | null | undefined): Promise<void> {
    const callback = update?.callback_query;
    const message = callback?.message || update?.message;
    const sender = callback?.from || message?.from;
    if (!sender || !message?.chat) return;
    const chatType = message.chat.type || 'private';
    const isSupergroup = chatType === 'supergroup' || chatType === 'group';
    const isPrivate = chatType === 'private';
    const senderId = String(sender.id);
    const incomingChatId = String(message.chat.id);

    if (!this.ownerId) {
      this.ownerId = senderId;
    }

    const isOwner = Boolean(this.ownerId && senderId === this.ownerId);

    if (incomingChatId !== this.chatId) {
      if (callback) return;
      const text = String(message?.text || '').trim();
      const isActivation = /^\/(?:status|cockpit|start|connect)(?:@\w+)?/i.test(text);
      if (!isActivation) return;

      if (isPrivate && isOwner && senderId === incomingChatId) {
        this.chatId = incomingChatId;
        this.isForum = false;
        if (typeof this.onChatIdChange === 'function') {
          try { void this.onChatIdChange(this.chatId); } catch {}
        }
      } else if (isSupergroup && isOwner) {
        this.chatId = incomingChatId;
        this.isForum = Boolean(message.chat.is_forum || incomingChatId.startsWith('-100'));
        if (typeof this.onChatIdChange === 'function') {
          try { void this.onChatIdChange(this.chatId); } catch {}
        }
        try {
          void this.api('getChat', { chat_id: this.chatId }).then((chatInfo) => {
            if ((chatInfo as TelegramChat | null)?.is_forum) this.isForum = true;
          }).catch(() => {});
        } catch {}
      } else {
        return;
      }
    } else {
      if (!isOwner) return;
    }
    this.pruneActions();
    if (callback) {
      const data = String(callback.data || '');
      const match = /^(approve|reject):([a-f0-9]{24})$/.exec(data);
      if (match) {
        const action = this.actions.get(match[2]);
        this.actions.delete(match[2]);
        let feedback = 'This request has expired or was already answered.';
        try {
          if (action?.isPending()) feedback = await action.respond(match[1] === 'approve') === false ? feedback : (match[1] === 'approve' ? 'Approved once.' : 'Rejected.');
        } catch { feedback = 'Could not answer. Review this request in the editor.'; }
        await this.api('answerCallbackQuery', { callback_query_id: callback.id, text: feedback }).catch(() => {});
        await this.api('editMessageReplyMarkup', { chat_id: this.chatId, message_id: message.message_id, reply_markup: { inline_keyboard: [] } }).catch(() => {});
        return;
      }

      // Check registered callback handlers
      let handled = false;
      const threadId = message?.message_thread_id || null;
      for (const [prefix, handler] of this.callbackHandlers) {
        if (data === prefix || data.startsWith(prefix + ':')) {
          handled = true;
          try {
            await handler(callback, data, {
              answer: (text, opts) => this.answerCallback(callback.id, text, opts),
              edit: (text, opts) => this.editMessage(message.message_id, text, opts),
              reply: (text, opts) => this.sendMarkdown(text, { ...(threadId ? { message_thread_id: threadId } : {}), ...opts }),
              message,
            });
          } catch {
            await this.answerCallback(callback.id, 'Action failed.');
          }
          break;
        }
      }
      if (!handled) {
        await this.answerCallback(callback.id);
      }
      return;
    }
    const threadId = message?.message_thread_id || null;
    const sendReply: ReplyFn = (text, opts = {}) => this.sendMarkdown(text, { ...(threadId ? { message_thread_id: threadId } : {}), ...opts });
    const text = String(message.text || '').trim();
    if (message.reply_to_message && !text.startsWith('/')) {
      const id = message.reply_to_message.message_id;
      const question = this.questionMessages.get(id);
      if (question && text) {
        this.questionMessages.delete(id);
        const result = question.isPending() ? await question.respond(text) : false;
        await sendReply(result === false ? 'This question was already answered or cancelled.' : typeof result === 'string' ? result : 'Answer saved.');
        return;
      }
      if (this.pastQuestionIds && this.pastQuestionIds.has(id)) {
        await sendReply('That question is no longer pending. Use /status to check your chats.');
        return;
      }
    }
    const match = text.match(/^\/([\w-]+)(?:@\w+)?(?:\s+([\s\S]+))?$/);
    const handler = match && this.commands.get(match[1].toLowerCase());
    if (handler) {
      try { await handler((match[2] || '').trim().split(/\s+/).filter(Boolean), sendReply, match[2] || ''); }
      catch (error) { await sendReply(`Could not complete that command: ${this.safeError(errorMessage(error))}`); }
      return;
    }

    // Check rawHandler for conversational prompts or dock buttons
    if (this.rawHandler) {
      try {
        await this.rawHandler(text, message, sendReply);
        return;
      } catch (error) {
        await sendReply(`Could not complete that message: ${this.safeError(errorMessage(error))}`);
        return;
      }
    }

    await sendReply('Use /help for commands. To send work: /prompt codex <your message>');
  }

  safeError(message: unknown): string { return String(message || 'Telegram request failed.').split(this.botToken || '\0').join('[token]').slice(0, 300); }

  api(method: string, payload: Record<string, unknown> = {}, { signal }: { signal?: AbortSignal } = {}): Promise<unknown> {
    if (!this.botToken) return Promise.reject(new Error('Telegram bot token is missing.'));
    const endpoint = new URL(`${this.apiBaseUrl}/bot${this.botToken}/${method}`);
    const body = JSON.stringify(payload);
    const transport = endpoint.protocol === 'http:' ? http : https;
    return new Promise((resolve, reject) => {
      const request = transport.request(endpoint, { method: 'POST', signal, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, (response) => {
        let text = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => { text += chunk; if (text.length > 4 * 1024 * 1024) request.destroy(new Error('Telegram response is too large.')); });
        response.on('error', (error: Error) => reject(new Error(this.safeError(error.message))));
        response.on('end', () => {
          try {
            const parsed = JSON.parse(text || '{}') as { ok?: boolean; result?: unknown; description?: string; parameters?: { retry_after?: number } };
            const statusCode = response.statusCode ?? 0;
            if (statusCode >= 200 && statusCode < 300 && parsed.ok === true) resolve(parsed.result);
            else {
              const error: TelegramError = new Error(this.safeError(parsed.description || `Telegram HTTP ${response.statusCode}`));
              error.retryAfter = parsed.parameters?.retry_after;
              reject(error);
            }
          } catch { reject(new Error('Telegram returned an invalid response.')); }
        });
      });
      this.requests.add(request);
      request.once('close', () => this.requests.delete(request));
      request.setTimeout(35000, () => request.destroy(new Error('Telegram timed out. Check your internet connection.')));
      request.once('error', (error: Error) => reject(new Error(this.safeError(error.message))));
      request.write(body);
      request.end();
    });
  }
}

module.exports = { TelegramBridge, HELP, DOCK_KEYBOARD, makeDockKeyboard, escapeHtml, markdownToTelegramHtml };
