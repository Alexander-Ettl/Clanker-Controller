'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ext = require('../lib/external-sessions.ts') as typeof import('../lib/external-sessions');
const { DatabaseSync } = require('node:sqlite') as {
  DatabaseSync: new (location: string) => { exec(sql: string): void; prepare(sql: string): { run(...args: unknown[]): void }; close(): void };
};

function mkTmpHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-ext-sessions-'));
}

describe('external-sessions (all 5 vendors + dedup + tail-sync)', () => {
  it('scans, enriches via read-only SQLite, deduplicates, imports, and tail-syncs Claude, Codex, Antigravity, Copilot, and OpenCode', async () => {
    const home = mkTmpHome();
    const repoA = path.join(home, 'dev', 'alpha');
    const repoB = path.join(home, 'dev', 'beta');
    fs.mkdirSync(repoA, { recursive: true });
    fs.mkdirSync(repoB, { recursive: true });

    try {
      // 1. Claude Code JSONL (main + sidechain + active lock)
      const claudeDir = path.join(home, '.claude', 'projects', '-dev-alpha');
      fs.mkdirSync(claudeDir, { recursive: true });
      const claudeFile = path.join(claudeDir, 'claude-sess-1.jsonl');
      fs.writeFileSync(
        claudeFile,
        [
          JSON.stringify({
            type: 'user',
            sessionId: 'claude-sess-1',
            cwd: repoA,
            gitBranch: 'feat/import',
            timestamp: '2026-04-10T10:00:00Z',
            message: { role: 'user', content: 'Refactor the parser' },
          }),
          JSON.stringify({
            type: 'assistant',
            sessionId: 'claude-sess-1',
            timestamp: '2026-04-10T10:00:04Z',
            message: {
              role: 'assistant',
              model: 'claude-opus-4-6',
              content: [
                { type: 'thinking', thinking: 'Check parser entrypoints.' },
                { type: 'tool_use', id: 'tu-1', name: 'Read', input: { file_path: 'src/parser.ts' } },
                { type: 'text', text: 'I inspected src/parser.ts and simplified the tokenizer.' },
              ],
            },
          }),
          JSON.stringify({
            type: 'user',
            sessionId: 'claude-sess-1',
            timestamp: '2026-04-10T10:00:05Z',
            message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: 'export function parse() {}' }] },
          }),
        ].join('\n') + '\n',
      );
      // Sidechain must be filtered out
      fs.writeFileSync(
        path.join(claudeDir, 'claude-sidechain.jsonl'),
        JSON.stringify({
          type: 'user',
          isSidechain: true,
          sessionId: 'claude-sidechain',
          cwd: repoA,
          message: { role: 'user', content: 'Subagent task' },
        }) + '\n',
      );

      // 2. Codex rollout JSONL + state_5.sqlite
      const codexDir = path.join(home, '.codex', 'sessions', '2026', '04', '10');
      fs.mkdirSync(codexDir, { recursive: true });
      const codexFile = path.join(codexDir, 'rollout-2026-04-10T10-00-00-codex-sess-1.jsonl');
      fs.writeFileSync(
        codexFile,
        [
          JSON.stringify({
            type: 'session_meta',
            timestamp: '2026-04-10T10:01:00Z',
            payload: { id: 'codex-sess-1', cwd: repoA, git: { branch: 'main' } },
          }),
          JSON.stringify({
            type: 'turn_context',
            timestamp: '2026-04-10T10:01:01Z',
            payload: { cwd: repoA, model: 'gpt-5.4-codex' },
          }),
          JSON.stringify({
            type: 'response_item',
            timestamp: '2026-04-10T10:01:02Z',
            payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Add benchmark harness' }] },
          }),
          JSON.stringify({
            type: 'response_item',
            timestamp: '2026-04-10T10:01:05Z',
            payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Benchmark added.' }] },
          }),
        ].join('\n') + '\n',
      );

      // 3. Antigravity transcript.jsonl + conversation_summaries.db (main + subagent)
      const agyRoot = path.join(home, '.gemini', 'antigravity-cli');
      const agyMainLog = path.join(agyRoot, 'brain', 'agy-sess-1', '.system_generated', 'logs');
      const agySubLog = path.join(agyRoot, 'brain', 'agy-sub-1', '.system_generated', 'logs');
      fs.mkdirSync(agyMainLog, { recursive: true });
      fs.mkdirSync(agySubLog, { recursive: true });
      fs.writeFileSync(
        path.join(agyMainLog, 'transcript.jsonl'),
        [
          JSON.stringify({ type: 'USER_INPUT', created_at: '2026-04-10T10:02:00Z', content: '<USER_REQUEST>\nAudit build pipeline\n</USER_REQUEST>' }),
          JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: '2026-04-10T10:02:04Z', model: 'gemini-4-neon-high', content: 'Pipeline looks healthy.' }),
        ].join('\n') + '\n',
      );
      fs.writeFileSync(
        path.join(agySubLog, 'transcript.jsonl'),
        JSON.stringify({ type: 'USER_INPUT', created_at: '2026-04-10T10:02:01Z', content: 'Subagent work' }) + '\n',
      );
      const agyDb = new DatabaseSync(path.join(agyRoot, 'conversation_summaries.db'));
      agyDb.exec(`
        CREATE TABLE conversation_summaries (
          conversation_id TEXT, title TEXT, preview TEXT, step_count INTEGER,
          last_modified_time TEXT, workspace_uris TEXT, parent_conversation_id TEXT, not_fully_idle INTEGER
        );
      `);
      const insAgy = agyDb.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
      insAgy.run('agy-sess-1', 'Audit build pipeline', 'Audit build pipeline', 4, '2026-04-10 10:02:04+00:00', JSON.stringify([pathToFileURL(repoA).href]), '', 0);
      insAgy.run('agy-sub-1', 'Subagent', 'Subagent', 1, '2026-04-10 10:02:05+00:00', JSON.stringify([pathToFileURL(repoA).href]), 'agy-sess-1', 0);
      agyDb.close();

      // 4. GitHub Copilot CLI session-store.db (turns + sessions)
      const copilotRoot = path.join(home, '.copilot');
      fs.mkdirSync(copilotRoot, { recursive: true });
      const copilotDb = new DatabaseSync(path.join(copilotRoot, 'session-store.db'));
      copilotDb.exec(`
        CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd TEXT, repository TEXT, host_type TEXT, branch TEXT, summary TEXT, created_at TEXT, updated_at TEXT);
        CREATE TABLE turns (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, turn_index INTEGER, user_message TEXT, assistant_response TEXT, timestamp TEXT);
      `);
      copilotDb.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
        'cop-sess-1', repoA, 'alpha', 'github', 'main', 'Fix CI lint', '2026-04-10T10:03:00Z', '2026-04-10T10:03:10Z',
      );
      copilotDb.prepare('INSERT INTO turns (session_id, turn_index, user_message, assistant_response, timestamp) VALUES (?, ?, ?, ?, ?)').run(
        'cop-sess-1', 0, 'Why is lint failing?', 'Missing semicolon in index.ts.', '2026-04-10T10:03:05Z',
      );
      copilotDb.close();

      // 5. OpenCode SQLite (one in repoA, one in repoB)
      const ocDir = path.join(home, '.local', 'share', 'opencode');
      fs.mkdirSync(ocDir, { recursive: true });
      const ocDb = new DatabaseSync(path.join(ocDir, 'opencode.db'));
      ocDb.exec(`
        CREATE TABLE session_v2 (id TEXT PRIMARY KEY, project_id TEXT, parent_id TEXT, directory TEXT, title TEXT, model TEXT, time_created INTEGER, time_updated INTEGER, time_busy INTEGER, time_idle INTEGER, time_archived INTEGER);
        CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT);
        CREATE TABLE session_part (message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT, data TEXT);
      `);
      ocDb.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
        'oc-sess-1', 'p1', null, repoA, 'Optimize SQLite query', '{"id":"deepseek-v4.1"}', 1775815400000, 1775815410000, 0, 1775815410000, null,
      );
      ocDb.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
        'oc-sess-other', 'p2', null, repoB, 'Other repo task', '{"id":"deepseek-v4.1"}', 1775815400000, 1775815420000, 0, 1775815420000, null,
      );
      ocDb.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)').run(
        'm1', 'oc-sess-1', 'user', 1, 1775815400000, 1775815400000, JSON.stringify({ text: 'Speed up query' }),
      );
      ocDb.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)').run(
        'm2', 'oc-sess-1', 'assistant', 2, 1775815405000, 1775815405000, JSON.stringify({ model: { id: 'deepseek-v4.1' } }),
      );
      ocDb.prepare('INSERT INTO session_part VALUES (?, ?, ?, ?, ?)').run(
        'm2', 'oc-sess-1', 0, 'reasoning', JSON.stringify({ type: 'reasoning', text: 'Check index selectivity' }),
      );
      ocDb.prepare('INSERT INTO session_part VALUES (?, ?, ?, ?, ?)').run(
        'm2', 'oc-sess-1', 1, 'text', JSON.stringify({ type: 'text', text: 'Added composite index on (session_id, seq).' }),
      );
      ocDb.close();

      // Scan scoped to repoA with existing codex chat for deduplication
      const prevXdg = process.env.XDG_DATA_HOME;
      process.env.XDG_DATA_HOME = path.join(home, '.local', 'share');
      try {
        const scoped = await ext.scanExternalSessions({
          homeDir: home,
          cwd: repoA,
          includeAllFolders: false,
          existingChats: [{ id: 'existing-codex-chat', sessions: { codex: { id: 'codex-sess-1', seen: 2 } } }],
        });
        const agents = scoped.sessions.map((s) => s.agent).sort();
        assert.deepEqual(agents, ['claude', 'codex', 'copilot', 'gemini', 'opencode']);

        const codexSummary = scoped.sessions.find((s) => s.agent === 'codex')!;
        assert.equal(codexSummary.alreadyImported, true);
        assert.equal(codexSummary.existingChatId, 'existing-codex-chat');

        // Subagents/sidechains excluded
        assert.equal(scoped.sessions.some((s) => s.sessionId === 'claude-sidechain'), false);
        assert.equal(scoped.sessions.some((s) => s.sessionId === 'agy-sub-1'), false);
        // Other folder excluded when scoped
        assert.equal(scoped.sessions.some((s) => s.sessionId === 'oc-sess-other'), false);

        // All folders includes repoB
        const allFolders = await ext.scanExternalSessions({ homeDir: home, cwd: repoA, includeAllFolders: true });
        assert.equal(allFolders.sessions.some((s) => s.sessionId === 'oc-sess-other'), true);

        // Import each vendor and verify parsed messages
        const claudeImp = await ext.importExternalSession({ homeDir: home, agent: 'claude', sessionId: 'claude-sess-1', path: claudeFile });
        assert.equal(claudeImp.messages.length, 4); // user, thought, tool (with output), assistant
        assert.equal(claudeImp.messages[2].event?.output, 'export function parse() {}');
        assert.equal(claudeImp.gitBranch, 'feat/import');

        const copImp = await ext.importExternalSession({ homeDir: home, agent: 'copilot', sessionId: 'cop-sess-1', path: path.join(copilotRoot, 'session-store.db') });
        assert.equal(copImp.messages.length, 2);
        assert.equal(copImp.messages[1].text, 'Missing semicolon in index.ts.');

        const ocImp = await ext.importExternalSession({ homeDir: home, agent: 'opencode', sessionId: 'oc-sess-1', path: path.join(ocDir, 'opencode.db') });
        assert.equal(ocImp.messages.length, 3); // user, thought, assistant
        assert.equal(ocImp.messages[2].text, 'Added composite index on (session_id, seq).');

        const agyImp = await ext.importExternalSession({ homeDir: home, agent: 'gemini', sessionId: 'agy-sess-1', path: path.join(agyMainLog, 'transcript.jsonl') });
        assert.equal(agyImp.messages.length, 2);
        assert.equal(agyImp.cwd, repoA);

        // Incremental tail-sync after a new turn is appended externally to Claude JSONL
        const chat: any = {
          id: 'chat-claude-1',
          messages: [...claudeImp.messages],
          sessions: { claude: { id: 'claude-sess-1', seen: claudeImp.messages.length } },
          externalSource: {
            agent: 'claude',
            sessionId: 'claude-sess-1',
            path: claudeFile,
            byteOffset: claudeImp.byteOffset,
            mtimeMs: claudeImp.mtimeMs - 1000,
          },
        };
        fs.appendFileSync(
          claudeFile,
          JSON.stringify({
            type: 'user',
            sessionId: 'claude-sess-1',
            timestamp: '2026-04-10T10:05:00Z',
            message: { role: 'user', content: 'One more terminal follow-up' },
          }) + '\n' +
          JSON.stringify({
            type: 'assistant',
            sessionId: 'claude-sess-1',
            timestamp: '2026-04-10T10:05:03Z',
            message: { role: 'assistant', model: 'claude-opus-4-6', content: [{ type: 'text', text: 'Handled in terminal.' }] },
          }) + '\n',
        );
        const synced = await ext.tailSyncExternalSession({ chat, homeDir: home });
        assert.equal(synced.changed, true);
        assert.equal(synced.appended, 2);
        assert.equal(chat.messages.length, 6);
        assert.equal(chat.sessions.claude.seen, 6);

        // Project matching picks the most specific matching root
        const projId = ext.matchProjectIdForCwd(
          [{ id: 'p-root', root: path.join(home, 'dev') }, { id: 'p-alpha', root: repoA }],
          path.join(repoA, 'sub'),
          'fallback',
        );
        assert.equal(projId, 'p-alpha');
      } finally {
        if (prevXdg === undefined) delete process.env.XDG_DATA_HOME;
        else process.env.XDG_DATA_HOME = prevXdg;
      }
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
