'use strict';

// Details the agents viewer lost after a reload: the host's subagent log lives in memory only. The final answer is the
// Agent tool's result, saved in the chat; the model is in Claude Code's own subagent transcript, found by the agentId
// that result ends with (~/.claude/projects/<project>/<session>/subagents/agent-<agentId>.jsonl).

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const AGENT_TOOLS = new Set(['Agent', 'Task']);

function storedAgentOutput(messages, id) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const entry = messages[i];
    if (entry?.role === 'tool' && entry.event?.toolId === id && AGENT_TOOLS.has(entry.event.name)) return typeof entry.event.output === 'string' ? entry.event.output : '';
  }
  return '';
}

async function claudeSubagentModel(agentId, { cwd, home = os.homedir() }: Record<string, any> = {}) {
  if (!/^[\w-]{6,64}$/.test(agentId || '')) return '';
  const root = path.join(home, '.claude', 'projects');
  const preferred = cwd ? path.resolve(cwd).replace(/[^a-zA-Z0-9]/g, '-') : '';
  let projects = [];
  try { projects = await fs.promises.readdir(root); } catch { return ''; }
  projects.sort((a, b) => Number(b === preferred) - Number(a === preferred));
  for (const project of projects) {
    let sessions = [];
    try { sessions = await fs.promises.readdir(path.join(root, project)); } catch { continue; }
    for (const session of sessions) {
      const file = path.join(root, project, session, 'subagents', `agent-${agentId}.jsonl`);
      let handle;
      try { handle = await fs.promises.open(file); } catch { continue; }
      try {
        const { buffer, bytesRead } = await handle.read(Buffer.alloc(256 * 1024), 0, 256 * 1024, 0);
        for (const line of buffer.toString('utf8', 0, bytesRead).split('\n')) {
          if (!line.includes('"assistant"')) continue;
          try { const model = JSON.parse(line).message?.model; if (typeof model === 'string' && model) return model; } catch {}
        }
        return '';
      } finally { await handle.close(); }
    }
  }
  return '';
}

async function subagentDetails(messages, id, options) {
  const output = storedAgentOutput(messages, id);
  const agentId = /agentId:\s*([\w-]+)/.exec(output)?.[1];
  return { output, model: agentId ? await claudeSubagentModel(agentId, options) : '' };
}

module.exports = { storedAgentOutput, claudeSubagentModel, subagentDetails };
