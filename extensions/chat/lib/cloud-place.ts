'use strict';

// Chats that work in the providers' own clouds. It is one place to the person: the model of a message decides whose cloud
// gets it. This computer's hub hands the messages over through the vendor's own command (core/clankerd/src/cloud.rs); here
// is what the editor adds: the choice, the words, and the terminals that Claude and Gemini ask for.

type Json = Record<string, any>;

interface Cloud { id: string; agent: string; name: string; label: string; tool: string }

const CLOUDS: Record<string, Cloud> = Object.freeze({
  claude: { id: 'claude', agent: 'claude', name: 'Claude', label: 'Claude’s cloud', tool: 'claude' },
  codex: { id: 'codex', agent: 'codex', name: 'Codex', label: 'Codex’s cloud', tool: 'codex' },
  gemini: { id: 'gemini', agent: 'gemini', name: 'Gemini', label: 'Antigravity’s cloud', tool: 'gemini' },
  copilot: { id: 'copilot', agent: 'copilot', name: 'Copilot', label: 'Copilot’s cloud', tool: 'gh' },
});
/** The clouds in the list of places. */
const CLOUD = 'cloud';

const cloudOf = (agent: unknown): Cloud | null => (typeof agent === 'string' && Object.hasOwn(CLOUDS, agent) ? CLOUDS[agent] : null);
/** What names a place in the list: a computer's id, or the cloud. */
const placeKey = (place: Json | null | undefined): string | null => (!place ? null : place.cloud ? CLOUD : place.nodeId || null);

const isGitHub = (url: string): boolean => /^(?:https:\/\/(?:[^/@]+@)?|ssh:\/\/git@|git@)github\.com[:/][^/]+\/[^/]+$/i.test(String(url || '').trim());

/** Picks the user's configured remote sync hub when it is healthy, so Cloud stays private with zero GitHub pushes. */
function pickPrivateCloudHub(nodes: Json[] = [], preferredNodeId = ''): Json | null {
  const want = String(preferredNodeId || '').trim();
  if (!want || want === 'local') return null;
  const match = (nodes || []).find((node) => node && node.id === want);
  if (!match) return null;
  if (match.problem || match.state === 'offline') return null;
  return match;
}

const cloudRow = (github: boolean, privateHub: Json | null = null): Json => {
  if (privateHub) {
    const label = String(privateHub.label || 'your hub');
    return {
      id: CLOUD,
      label: 'Cloud',
      state: privateHub.state || 'online',
      busy: privateHub.busy || '',
      problem: '',
      off: false,
      viaNodeId: privateHub.id,
      viaLabel: label,
      host: `Private via ${label}`,
    };
  }
  return {
    id: CLOUD, label: 'Cloud', state: '', busy: '', problem: '', off: !github,
    host: github ? 'Runs with the lid closed' : 'For projects on GitHub. This one has no GitHub address',
  };
};

/** What the cloud does not see, said once before the first message. */
function leftBehind(cloud: Cloud, sent: Json): string {
  const start = cloud.id === 'codex' ? 'the default branch on GitHub' : sent.pushed ? 'your branch on GitHub' : 'the default branch on GitHub';
  const missing = [sent.uncommitted ? 'uncommitted changes' : '', (cloud.id === 'codex' ? sent.onDefaultBranch : sent.pushed) ? '' : 'commits that are not on that branch'].filter(Boolean);
  return missing.length ? `${cloud.label} starts from ${start}. It does not see your ${missing.join(' and ')}.` : '';
}

/** The rows above the composer, one for each cloud that has something to say. */
const cloudNotices = (tasks: Json[], running: boolean): Json[] => tasks.flatMap((task) => {
  const cloud = cloudOf(task.provider);
  const notice = cloud && cloudNotice(cloud, task, running);
  return notice ? [{ ...notice, provider: task.provider }] : [];
});

/** What one cloud is doing and what the person can do. */
function cloudNotice(cloud: Cloud, task: Json | null, running: boolean): Json | null {
  if (!task || running && cloud.id === 'codex') return null;
  const open = task.url ? [{ action: 'cloudOpen', label: 'Open' }] : [];
  if (task.busy) return { text: task.busy, working: true, actions: [] };
  if (task.start) return task.note ? { strong: `${cloud.name} has not started.`, text: task.note, actions: [{ action: 'cloudStart', label: 'Open the terminal', accent: true }] } : { text: `Opening a terminal for ${cloud.name}…`, working: true, actions: [] };
  if (cloud.id === 'codex') {
    if (task.waiting) return { strong: 'Codex goes on in its cloud.', text: task.note || 'The connection was interrupted. Its answer comes here by itself.', actions: [{ action: 'cloudLook', label: 'Check now' }] };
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

// --- Every message to Gemini ----------------------------------------------------------------------

/**
 * Hands a message to one of Antigravity's remote agents. They take messages only in a terminal, so it stays open: questions
 * of the agent appear there. The program itself is the terminal's process, so no shell reads the message.
 * Resolves when Antigravity is up, and fails when it gives up right away.
 */
async function startGemini(vscode: any, { binary, project, prompt, model = '', cwd, settleMs = 8000 }: { binary: string; project: string; prompt: string; model?: string; cwd: string; settleMs?: number }): Promise<void> {
  const terminal = vscode.window.createTerminal({
    name: 'Gemini’s cloud', cwd, shellPath: binary, env: { GEMINI_API_KEY: null }, // remote agents refuse to work with a key
    shellArgs: ['--remote-agent', `--project=${project}`, '--mode', 'accept-edits', ...(model ? ['--model', model] : []), '-i', prompt],
  });
  terminal.show(true);
  let listener: any;
  try {
    const code = await new Promise<number | null>((resolve) => {
      const timer = setTimeout(() => resolve(null), settleMs);
      timer.unref?.();
      listener = vscode.window.onDidCloseTerminal((other: any) => { if (other === terminal) { clearTimeout(timer); resolve(other.exitStatus?.code ?? 1); } });
    });
    if (code !== null) throw new Error('Antigravity ended before it took the message. Run “agy --remote-agent” in a terminal to see why.');
  } finally { listener?.dispose?.(); }
}

module.exports = { CLOUDS, CLOUD, cloudOf, placeKey, cloudRow, pickPrivateCloudHub, isGitHub, leftBehind, cloudNotice, cloudNotices, cloudPage, startClaudeSession, startGemini, sessionIn, firstWords };
