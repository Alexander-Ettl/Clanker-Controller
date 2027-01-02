'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { foreignChanges, agentNote, userNote, discards } = require('../lib/shared-folder.ts');

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

test('changes another chat made in the folder since the last turn are named, and nothing else is', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'shared-')));
  try {
    git(dir, 'init', '-q');
    const now = Date.now();
    const at = (name: string, minutesAgo: number) => { const when = new Date(now - minutesAgo * 60_000); fs.writeFileSync(path.join(dir, name), name); fs.utimesSync(path.join(dir, name), when, when); };
    at('mine.txt', 60);
    at('their new.txt', 5);
    const chat = { id: 'me', projectId: 'p', messages: [{ role: 'assistant', text: 'x', runTelemetry: { endedAt: now - 30 * 60_000 } }] };
    const other = { id: 'o', projectId: 'p', title: 'Spinner fix', lastRunAt: new Date(now - 10 * 60_000).toISOString() };
    const ask = (chats: any[], own: any = chat, running?: Set<string>) => foreignChanges({ dir, chats, chat: own, running });

    const found = await ask([other, { ...other, id: 'me' }]);
    assert.deepEqual(found, { titles: ['Spinner fix'], files: ['their new.txt'] });
    assert.match(agentNote(found), /their new\.txt.*Do not discard them/);
    assert.match(userNote(found), /^Another chat \("Spinner fix"\).*One file/);

    const early = new Date(now - 45 * 60_000).toISOString();
    assert.equal(await ask([{ ...other, lastRunAt: early }]), null, 'it ran before');
    assert.ok(await ask([{ ...other, lastRunAt: early }], chat, new Set(['o'])), 'it is still running');
    for (const no of [{ projectId: 'q' }, { worktreePath: '/w' }, { elsewhere: true }]) assert.equal(await ask([{ ...other, ...no }]), null);
    assert.equal(await ask([other], { ...chat, worktree: { path: '/w' } }), null);
    assert.deepEqual((await ask([other], { ...chat, messages: [] })).files, ['mine.txt', 'their new.txt'], 'a new chat made none of them');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('commands that can throw away work are told from those that cannot', () => {
  for (const yes of ['git reset --hard', 'cd x && git reset --hard origin/main', 'git clean -fd', 'git clean -d -f', 'git -C /a clean --force', 'git checkout -- .', 'git checkout .', 'git checkout -f main', 'git restore src/a.ts', 'git stash', 'git stash push -u', 'git stash drop']) assert.equal(discards(yes), true, yes);
  for (const no of ['git reset HEAD a.txt', 'git reset --soft HEAD~1', 'git clean -n', 'git checkout main', 'git checkout -b fix', 'git stash list', 'git stash pop', 'git status', 'npm run clean -f', 'git log; rm -f a', undefined]) assert.equal(discards(no), false, String(no));
});
