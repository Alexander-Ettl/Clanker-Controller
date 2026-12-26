'use strict';

// Chats that work in a provider's own cloud. This computer's hub hands the messages over through the vendor's own
// command (core/clankerd/src/cloud.rs); here is what the editor adds: the choice, the words, and Claude's first step.

type Json = Record<string, any>;

interface Cloud { id: string; agent: string; name: string; label: string; tool: string; about: string }

const CLOUDS: Record<string, Cloud> = Object.freeze({
  claude: { id: 'claude', agent: 'claude', name: 'Claude', label: 'Claude’s cloud', tool: 'claude', about: 'Starts from GitHub · uses your Claude plan' },
  codex: { id: 'codex', agent: 'codex', name: 'Codex', label: 'Codex’s cloud', tool: 'codex', about: 'Starts from GitHub · uses your ChatGPT plan' },
  copilot: { id: 'copilot', agent: 'copilot', name: 'Copilot', label: 'Copilot’s cloud', tool: 'gh', about: 'One task · answers with a pull request' },
});
const PREFIX = 'cloud:';

/** `cloud:codex` in the list of places. */
const cloudOf = (key: unknown): Cloud | null => (typeof key === 'string' && key.startsWith(PREFIX) && Object.hasOwn(CLOUDS, key.slice(PREFIX.length)) ? CLOUDS[key.slice(PREFIX.length)] : null);
/** What names a place in the list: a computer's id, or the cloud. */
const placeKey = (place: Json | null | undefined): string | null => (!place ? null : place.cloud ? PREFIX + place.cloud : place.nodeId || null);

const isGitHub = (url: string): boolean => /^(?:https:\/\/(?:[^/@]+@)?|ssh:\/\/git@|git@)github\.com[:/][^/]+\/[^/]+$/i.test(String(url || '').trim());

const cloudRows = (): Json[] => Object.values(CLOUDS).map(({ id, label, about }) => ({ id: PREFIX + id, label, host: about, state: '', busy: '', problem: '' }));

/** What the cloud does not see, said once before the first message. */
function leftBehind(cloud: Cloud, sent: Json): string {
  const start = cloud.id === 'codex' ? 'the default branch on GitHub' : sent.pushed ? 'your branch on GitHub' : 'the default branch on GitHub';
  const missing = [sent.uncommitted ? 'uncommitted changes' : '', (cloud.id === 'codex' ? sent.onDefaultBranch : sent.pushed) ? '' : 'commits that are not on that branch'].filter(Boolean);
  return missing.length ? `${cloud.label} starts from ${start}. It does not see your ${missing.join(' and ')}.` : '';
}

/** The row above the composer: what the cloud is doing and what the person can do. */
function cloudNotice(cloud: Cloud, task: Json | null, running: boolean): Json | null {
  if (!task || running) return null;
  const open = task.url ? [{ action: 'cloudOpen', label: 'Open' }] : [];
  if (task.busy) return { text: task.busy, working: true, actions: [] };
  if (cloud.id === 'codex') {
    if (!task.since || task.fetched === task.since) return task.note ? { text: task.note, actions: [] } : null;
    return { strong: task.note ? '' : 'Codex keeps its changes in its cloud.', text: task.note || 'It costs a short turn to get them.', actions: [{ action: 'cloudFetch', label: 'Get changes', accent: true }] };
  }
  if (task.waiting) return { strong: `${cloud.name} is working in its cloud.`, text: task.note || '', actions: [...open, { action: 'cloudLook', label: 'Check now' }] };
  return task.note ? { text: task.note, actions: [...open, ...(task.unmerged ? [{ action: 'cloudLook', label: 'Try again' }] : [])] } : null;
}

/** Only the two pages a cloud's work is on. */
const cloudPage = (url: unknown): string => (/^https:\/\/(?:claude\.ai\/code\/|github\.com\/)[\w./?=&#%-]+$/.test(String(url || '')) ? String(url) : '');

// --- Claude's first step ------------------------------------------------------------------------

const ESCAPES = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b\[[0-9;?<>=]*[ -/]*[@-~]|\u001b[@-Z\\-_]/g;
const SESSION = /\b(?:session|cse)_[A-Za-z0-9]{10,70}/;
const sessionIn = (text: string): string => SESSION.exec(text.replace(ESCAPES, ''))?.[0] || '';

/** Goes into a shell between double quotes, so only letters, digits and harmless signs stay. */
const firstWords = (title: string): string => `Wait for my next message${title ? `. It is about: ${title.replace(/[^\p{L}\p{N} ,.-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60)}` : ''}`;

/**
 * Starts a session with `claude --cloud` in a terminal the person sees. Claude Code only starts one from a terminal, and
 * asks there before it trusts a folder or uploads a repository; those answers belong to the person, so nothing types them.
 * Resolves to the session, or to '' when the person gave up.
 */
async function startClaudeSession(vscode: any, { cwd, title = '', shellWaitMs = 5000 }: { cwd: string; title?: string; shellWaitMs?: number }): Promise<string> {
  const command = `claude --cloud "${firstWords(title)}"`;
  const terminal = vscode.window.createTerminal({ name: 'Claude’s cloud', cwd });
  terminal.show();
  const listeners: any[] = [];
  let closed = false;
  const gone = new Promise<string>((resolve) => listeners.push(vscode.window.onDidCloseTerminal((other: any) => { if (other === terminal) { closed = true; resolve(''); } })));
  const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });
  try {
    for (const until = Date.now() + shellWaitMs; !terminal.shellIntegration && !closed && Date.now() < until;) await Promise.race([pause(100), gone]);
    if (closed) return '';
    const shell = terminal.shellIntegration;
    if (shell?.executeCommand) {
      const read = async (): Promise<string> => {
        let text = '';
        for await (const chunk of shell.executeCommand(command).read()) {
          text = (text + chunk).slice(-20_000);
          if (sessionIn(text)) { await Promise.race([pause(150), gone]); return sessionIn(text); }
        }
        return sessionIn(text);
      };
      const session = await Promise.race([read(), gone]);
      if (session || closed) return session;
    } else terminal.sendText(command, true);
    // This terminal does not let the editor read along.
    const typed = await vscode.window.showInputBox({
      title: 'Claude’s cloud', prompt: 'When Claude has created the session, paste the address it prints after “View:”.', placeHolder: 'https://claude.ai/code/session_…', ignoreFocusOut: true,
      validateInput: (text: string) => (!text || sessionIn(text) ? '' : 'The address looks like https://claude.ai/code/session_…'),
    });
    return sessionIn(String(typed || ''));
  } finally {
    for (const listener of listeners) listener?.dispose?.();
  }
}

module.exports = { CLOUDS, cloudOf, placeKey, cloudRows, isGitHub, leftBehind, cloudNotice, cloudPage, startClaudeSession, sessionIn, firstWords };
