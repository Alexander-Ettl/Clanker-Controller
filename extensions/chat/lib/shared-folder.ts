'use strict';

// Several chats can work in one project folder. An agent that finds changes it did not make may take them for leftovers and
// discard them. So before a turn it hears which ones came from elsewhere, and after a turn that discarded something the user does.

const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { execFile, execFileSync } = require('node:child_process') as typeof import('node:child_process');

type Json = Record<string, any>;

const WEEK_MS = 7 * 86_400_000;
const LISTED = 12;

/** The chats that worked in the same folder after `since`, the latest first. `running`: ids of chats with a turn right now. */
function othersSince(chats: Json[], { chatId, projectId, since, running = new Set() }: { chatId: string; projectId: string | null; since: number; running?: Set<string> }): Json[] {
  if (!projectId) return [];
  return chats
    .filter((chat) => chat.id !== chatId && chat.projectId === projectId && !chat.worktreePath && !chat.elsewhere && (running.has(chat.id) || Date.parse(chat.lastRunAt || '') > since))
    .sort((a, b) => (Date.parse(b.lastRunAt || '') || 0) - (Date.parse(a.lastRunAt || '') || 0));
}

/** Uncommitted files that were written after `since`. A deleted file has no time, so it is left out. */
async function changedSince(dir: string, since: number): Promise<string[]> {
  const run = (args: string[]) => new Promise<string>((resolve) => {
    execFile('git', args, { cwd: dir, encoding: 'utf8', timeout: 5000, maxBuffer: 16 * 1024 * 1024, windowsHide: true, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }, (error, stdout) => resolve(error ? '' : stdout));
  });
  const [top, status] = await Promise.all([run(['rev-parse', '--show-toplevel']), run(['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all'])]);
  const root = top.trim();
  if (!root) return [];
  return status.split('\0').filter((entry) => entry.length > 3).map((entry) => entry.slice(3)).filter((file) => {
    try { return fs.statSync(path.join(root, file)).mtimeMs > since; } catch { return false; }
  });
}

/** When this chat last worked: the end of its last reply, or a week ago for a chat that has none. */
function lastWorked(messages: Json[], now = Date.now()): number {
  const reply = messages.findLast((entry) => entry.role === 'assistant' && !entry.compact && !entry.inProgress);
  return Number(reply?.runTelemetry?.endedAt) || Number(reply?.historyStartedAt) || Date.parse(reply?.at || '') || now - WEEK_MS;
}

async function foreignChanges({ dir, chats, chat, running }: { dir: string; chats: Json[]; chat: Json; running?: Set<string> }): Promise<{ titles: string[]; files: string[] } | null> {
  if (chat.worktree || chat.place) return null;
  const since = lastWorked(chat.messages || []);
  const others = othersSince(chats, { chatId: chat.id, projectId: chat.projectId || null, since, running });
  if (!others.length) return null;
  const files = await changedSince(dir, since);
  return files.length ? { titles: others.slice(0, 3).map((other) => String(other.title || '').replace(/\s+/g, ' ').slice(0, 80)).filter(Boolean), files } : null;
}

const listed = (files: string[], most = LISTED): string => files.slice(0, most).join(', ') + (files.length > most ? ` and ${files.length - most} more` : '');
const count = (files: string[]): string => (files.length === 1 ? 'One file' : `${files.length} files`);

function agentNote({ files }: { files: string[] }): string {
  return `[Another chat works in this folder too. Uncommitted changes that were made here since your last turn, or before this chat began: ${listed(files)}. They may not be yours. Do not discard them with git reset, clean, checkout, restore or stash. If they are in the way, ask the user.]`;
}

function userNote({ titles, files }: { titles: string[]; files: string[] }): string {
  return `${titles.length ? `Another chat ("${titles[0]}")` : 'Another chat'} worked in this folder too. ${count(files)} with uncommitted changes may be from there: ${listed(files, 4)}. The agent was told to leave them alone. To give this chat its own copy, type /worktree new.`;
}

const DISCARDS = /\bgit\b[^\n;&|]*\s(?:reset\b[^\n;&|]*--(?:hard|merge|keep)|clean\b[^\n;&|]*\s-\w*f|clean\b[^\n;&|]*--force|checkout\b[^\n;&|]*(?:\s--\s|\s\.(?:\s|$)|\s-f\b|--force)|restore\b|stash\b(?!\s+(?:list|show|apply|pop|create|branch)))/;

/** Whether a command can throw away work that is not committed. */
const discards = (command: unknown): boolean => typeof command === 'string' && DISCARDS.test(command);

/**
 * Uncommitted work from before the turn that is gone after it: new files that are missing (`plans[].revive`), and edited
 * files that are back at the commit the turn began on.
 */
function lostFiles(plans: Json[]): string[] {
  const git = (root: string, args: string[]): string[] => {
    try { return execFileSync('git', args, { cwd: root, encoding: 'utf8', timeout: 20000, maxBuffer: 64 * 1024 * 1024, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).split('\0').filter(Boolean); } catch { return []; }
  };
  return plans.flatMap(({ root, snapshot, kept, restore = [], revive = [] }) => {
    if (!kept) return []; // there was nothing uncommitted
    const edited = new Set(git(root, ['diff', '--name-only', '--no-renames', '-z', `${kept}^1`, snapshot]));
    const still = new Set(git(root, ['diff', '--name-only', '--no-renames', '-z', `${kept}^1`]));
    return [...restore.filter((file: string) => edited.has(file) && !still.has(file)), ...revive];
  });
}

const lostNote = (files: string[]): string => `This turn discarded uncommitted changes from before it: ${listed(files, 6)}. Undo turn brings ${files.length === 1 ? 'it' : 'them'} back.`;

module.exports = { othersSince, changedSince, lastWorked, foreignChanges, agentNote, userNote, discards, lostFiles, lostNote };
