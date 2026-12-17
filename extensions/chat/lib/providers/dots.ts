'use strict';

// Dots provider: "GPT 6.3 Astra via <Dot>" in the model picker. Each connected agent contact (People → agent with a
// bridge entry) is one model. A turn runs `clankerd dots run` with the prompt on stdin; that leaves a task (or, for a
// follow-up in the same chat, a steer) in the agent's thread, follows the thread and prints JSON lines mapped below.
// The Dot's branch or patch lands in a review worktree on `dots/<task8>`; full access also applies clean task changes locally.
// Registered at run time (like the ACP presets) because its models come from the user's People list.

const fs = require('node:fs');
const path = require('node:path');

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const DOTS_COLOR = '#10a37f';
const DOTS_MODEL_LABEL = 'GPT 6.3 Astra';

type DotsAgent = { contactId: string; name: string };
type DotsModel = { id: string; agent: 'dots'; model: string; effort: null; label: string; company: string; harness: string; hint: string; isDefault: boolean };

function readJson(file: string): any {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

/** Agent contacts that have a bridge entry (connected), with their display names from contacts.json. */
function connectedAgents(sessionDir: string | null | undefined): DotsAgent[] {
  if (!sessionDir) return [];
  const bridge = readJson(path.join(sessionDir, 'people', 'bridge.json'));
  const contactsRaw = readJson(path.join(sessionDir, 'contacts.json'));
  const contacts: any[] = Array.isArray(contactsRaw) ? contactsRaw : Array.isArray(contactsRaw?.contacts) ? contactsRaw.contacts : [];
  const byId = new Map(contacts.filter((c) => c && c.kind === 'agent').map((c) => [String(c.id), c]));
  const out: DotsAgent[] = [];
  for (const entry of Array.isArray(bridge?.agents) ? bridge.agents : []) {
    const contactId = text(entry?.contactId);
    const contact = byId.get(contactId);
    if (!ID_RE.test(contactId) || !contact) continue; // test or orphaned bridge entries have no contact
    out.push({ contactId, name: text(contact.name).trim().slice(0, 60) || 'Dot' });
  }
  return out;
}

function dotsModels(sessionDir: string | null | undefined): DotsModel[] {
  return connectedAgents(sessionDir).map((agent, i) => ({
    id: `dots-${agent.contactId.slice(0, 8)}`,
    agent: 'dots',
    model: agent.contactId,
    effort: null,
    label: `${DOTS_MODEL_LABEL} via ${agent.name}`,
    company: 'OpenAI',
    harness: 'Dots',
    hint: `Runs on ${agent.name} in the cloud; full access applies clean changes locally`,
    isDefault: i === 0,
  }));
}

/** One JSON line of `clankerd dots run`; null for lines with nothing to show. */
function normalizeEvent(raw: any): any {
  if (!raw || typeof raw !== 'object') return undefined;
  switch (raw.type) {
    case 'session':
      return text(raw.sessionId) ? { type: 'session', sessionId: raw.sessionId, agent: 'dots' } : null;
    case 'status':
      return text(raw.text) ? { type: 'thought', text: `${raw.text}\n`, agent: 'dots' } : null;
    case 'reaction':
      return text(raw.emoji) ? { type: 'reaction', emoji: raw.emoji, agent: 'dots' } : null;
    case 'text':
      return text(raw.text) ? { type: 'delta', text: raw.text, model: 'dots', agent: 'dots' } : null;
    case 'result': {
      const worktree = text(raw.worktree);
      const branch = text(raw.branch);
      const taskId = text(raw.taskId);
      if (!worktree) return null;
      const detail = raw.diffBase ? { diffBase: text(raw.diffBase), applied: raw.applied === true, contactId: text(raw.contactId) } : {};
      const status = raw.applied ? 'Applied to your working tree.' : text(raw.applyError) || 'Ready for review.';
      return [
        { type: 'delta', text: `\n\n${status} **Review worktree:** \`${worktree}\`${branch ? ` on branch \`${branch}\`` : ''}.\n`, model: 'dots', agent: 'dots' },
        { type: 'dots_worktree', worktree, branch, taskId, ...detail, agent: 'dots' },
      ];
    }
    case 'done':
      return { type: 'turn_complete', agent: 'dots', ...(raw.status === 'failed' ? { error: true } : {}) };
    case 'error':
      return [
        { type: 'delta', text: text(raw.message) || 'The Dot bridge failed.', model: 'dots', agent: 'dots' },
        { type: 'turn_complete', agent: 'dots', error: true },
      ];
    default:
      return null;
  }
}

/**
 * The runtime descriptor. `sessionDir` locates `people/`; `binary()` returns the clankerd path (or null when it is
 * not built/bundled, which the engine shows as a missing-binary card).
 */
function createDotsProvider({ sessionDir, binary }: { sessionDir: string | null; binary: () => string | null }) {
  const names = () => new Map(connectedAgents(sessionDir).map((a) => [a.contactId, a.name]));
  return {
    id: 'dots',
    name: 'Dots',
    accountName: 'Dots (cloud agents)',
    company: 'OpenAI',
    cli: 'clankerd',
    color: DOTS_COLOR,
    optional: true,
    autoEnabled: true,
    headlessApprovals: true,
    locate() {
      const bin = binary();
      return bin ? [bin] : [];
    },
    login: [],
    install: '',
    authStatus: {
      args: ['--version'],
      interpret(result: { missing?: boolean } | null | undefined) {
        if (result?.missing) return 'missing';
        return connectedAgents(sessionDir).length ? 'connected' : 'signin';
      },
    },
    latestVersion: async () => null,
    discoverModels: async () => dotsModels(sessionDir),
    commandFor({ command, fullPrompt, model, resume, cwd, attachments = [], permissionMode, choice }: { command: string; attachments?: string[]; permissionMode?: string; choice?: { planMode?: boolean }; fullPrompt: string; model?: string | null; resume?: string | null; cwd?: string }) {
      const contact = ID_RE.test(String(model || '')) ? String(model) : connectedAgents(sessionDir)[0]?.contactId || '';
      const args = ['dots', 'run', '--session-dir', String(sessionDir || ''), '--contact', contact, '--name', names().get(contact) || 'Dot'];
      if (choice?.planMode) args.push('--intent', 'review');
      else if (permissionMode === 'fullAccess') args.push('--auto-apply');
      for (const file of attachments) args.push('--attachment', file);
      if (resume && ID_RE.test(resume)) args.push('--task', resume);
      if (cwd) args.push('--cwd', cwd);
      return { command, args, input: `${fullPrompt}\n` };
    },
    normalizeEvent,
  };
}

/** Turn queue attachments are paths, scheduled attachments are staged file records. */
function queueItem(sourceQueueId: string, item: Record<string, any>, workspace: string) {
  const prompt = String(item.prompt || item.text || '');
  if (!prompt.trim()) throw Error('A selected prompt is empty. Edit it before sending.');
  return {
    sourceQueueId,
    title: String(item.promptTitle || item.label || prompt).slice(0, 80),
    prompt,
    ...(item.planMode ? { intent: 'review' } : {}),
    attachmentPaths: (item.attachments || []).map((a: any) => {
      const file = typeof a === 'string' ? a : a?.absolutePath || a?.relativePath;
      if (!file) throw Error('A queued attachment is missing.');
      return path.resolve(item.workspaceDir || workspace, file);
    }),
  };
}

module.exports = { queueItem, createDotsProvider, dotsModels, connectedAgents, normalizeEvent, DOTS_COLOR };
