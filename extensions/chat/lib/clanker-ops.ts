'use strict';

// The one list of host operations an agent can ask for, and the typed MCP tools built on them.
// `clanker-ctl`, the MCP server, the control socket and `handleCtlOp` all read it, so a new feature is added here once:
// an entry in OPS, a `case` in handleCtlOp, and, only if agents need it without a shell, a tool below.
// test/clanker-mcp.test.ts fails when these places (or the Rust list in core/clankerd/src/ctl_server.rs) drift apart.

/** read: changes nothing · ui: only what the user sees · write: project or run state · external: leaves this machine or runs code */
type Effect = 'read' | 'ui' | 'write' | 'external';
type OpSpec = { effect: Effect; /** may a routine worker lane call it? */ worker: boolean; usage?: string };
type Json = Record<string, any>;
type ToolSpec = {
  name: string;
  title: string;
  description: string;
  inputSchema: Json;
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean };
  /** Every operation this tool can reach. Tools whose operations a worker lane may not call are not offered to one. */
  ops: string[];
  /** Turns valid arguments into one operation, or returns what is wrong with their combination. */
  plan: (args: Json) => { op: string; params: Json; timeoutMs?: number } | { error: string };
};

const OPS: Readonly<Record<string, OpSpec>> = Object.freeze({
  'routine.start': { effect: 'external', worker: false, usage: 'routine start <file.md>' },
  'routine.status': { effect: 'read', worker: true, usage: 'routine status [runId]' },
  'routine.wait': { effect: 'read', worker: true, usage: 'routine wait [runId] [--timeout 600]' },
  'routine.control': { effect: 'write', worker: false, usage: 'routine pause|resume|cancel|retry|skip [runId]' },
  'queue.inspect': { effect: 'read', worker: true, usage: 'queue list' },
  'queue.split': { effect: 'external', worker: false, usage: 'queue split --lanes-json \'[{"id":"w1","prompt":"..."}]\' [--title "..."] [--no-merge] [--gate "npm test"]' },
  'wt.list': { effect: 'read', worker: true, usage: 'wt list | new <name> | status' },
  'wt.status': { effect: 'read', worker: true },
  'wt.create': { effect: 'write', worker: false },
  'tree.summary': { effect: 'read', worker: true, usage: 'tree' },
  'agent.delegate': { effect: 'external', worker: false, usage: 'agent delegate --to "<model>" --task <name> --prompt "<text>" [--wait] [--timeout 540]' },
  'preview.open': { effect: 'ui', worker: true, usage: 'preview open <http://127.0.0.1:PORT/...> [--title "Remotion Studio"] [--kind video-studio|web|cad]' },
  'stage.list': { effect: 'read', worker: true, usage: 'stage list' },
  'stage.open': { effect: 'ui', worker: true, usage: 'stage open <cad|web|github|file> <target> [--slot <id>] [--title "..."]' },
  'stage.close': { effect: 'ui', worker: false, usage: 'stage close <slot>' },
  'media.list': { effect: 'read', worker: true, usage: 'media list | add <path> | inspect <id-or-name>' },
  'media.add': { effect: 'write', worker: true },
  'media.inspect': { effect: 'read', worker: true },
  'lane.inspect': { effect: 'read', worker: true, usage: 'lane inspect [runId] [--lane <id>] [--with-snapshots]' },
  'lane.steer': { effect: 'write', worker: false, usage: 'lane steer <laneId> --prompt "<instruction>" [--run <runId>] [--interrupt]' },
  'lane.handoff': { effect: 'write', worker: false, usage: 'lane handoff --from <srcLane> --to <dstLane> [--note "<text>"] [--run <runId>]' },
  'supervisor.start': { effect: 'write', worker: false, usage: 'supervisor start|stop|tick|status [runId] [--model <id>] [--interval 45] [--max-ticks 12]' },
  'supervisor.stop': { effect: 'write', worker: false },
  'supervisor.tick': { effect: 'write', worker: false },
  'supervisor.status': { effect: 'read', worker: true },
  'vscode.commands': { effect: 'read', worker: true, usage: 'vscode commands [--prefix <id>] | run <id> [--args \'[...]\']' },
  'vscode.command': { effect: 'external', worker: false },
  'module.list': { effect: 'read', worker: true, usage: 'module list | install <id> --reason "<what you need it for>" [--timeout 300]' },
  'module.install': { effect: 'external', worker: false },
  'secret.list': { effect: 'read', worker: true },
  'secret.run': { effect: 'external', worker: true },
  'people.list': { effect: 'read', worker: true, usage: 'people list | read <contact> [--limit 20] [--no-mark-read] | react <contact> <emoji> [--message <id>] [--remove] | send <dot> "<text>"' },
  'people.read': { effect: 'external', worker: true }, // records a read receipt unless markRead is false
  'people.react': { effect: 'external', worker: false },
  'people.send': { effect: 'external', worker: false },
  'builds.handoff': { effect: 'external', worker: false, usage: 'builds handoff "<prompt>" [--out <dir>] [--no-open] | watch [--out <dir>] | status | stop' },
  'builds.status': { effect: 'read', worker: true },
  'builds.stop': { effect: 'write', worker: false },
});

/** Operations a routine worker lane may not call. Mirrored by WORKER_FORBIDDEN_OPS in core/clankerd/src/ctl_server.rs. */
const WORKER_FORBIDDEN_OPS: ReadonlySet<string> = new Set(Object.keys(OPS).filter((op) => !OPS[op].worker));

const ctlUsage = () => Object.values(OPS).flatMap((spec) => (spec.usage ? [`clanker-ctl ${spec.usage}`] : []));
const unknownOp = (op: string) => `Unknown operation "${op}". Valid: ${Object.keys(OPS).join(', ')}.`;

const str = (description: string, extra: Json = {}) => ({ type: 'string', minLength: 1, description, ...extra });
const schema = (properties: Json, required: string[] = []) => ({ type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false });
const hints = (readOnlyHint: boolean, destructiveHint: boolean, idempotentHint: boolean, openWorldHint: boolean) => ({ readOnlyHint, destructiveHint, idempotentHint, openWorldHint });
/** Drops absent keys so defaults stay with the host. */
const pick = (args: Json, ...keys: string[]) => Object.fromEntries(keys.filter((key) => args[key] !== undefined).map((key) => [key, args[key]]));

/** `clanker_inspect` targets: the operation, and the arguments that mean something for it. */
const INSPECT_TARGETS: Record<string, { op: string; uses: string[] }> = {
  queue: { op: 'queue.inspect', uses: [] },
  routine: { op: 'routine.status', uses: ['runId', 'waitSec'] },
  lanes: { op: 'lane.inspect', uses: ['runId', 'laneId'] },
  tree: { op: 'tree.summary', uses: [] },
  changes: { op: 'wt.status', uses: [] },
  wt: { op: 'wt.list', uses: [] },
  stage: { op: 'stage.list', uses: [] },
  media: { op: 'media.list', uses: [] },
  people: { op: 'people.list', uses: ['contact', 'limit'] },
  'vscode.commands': { op: 'vscode.commands', uses: ['prefix', 'limit'] },
  secrets: { op: 'secret.list', uses: [] },
  modules: { op: 'module.list', uses: [] },
};
/** Some clients give up on a tool call after 60 s, so a wait stays under that; the agent calls again. */
const MAX_WAIT_SEC = 50;

const TOOLS: readonly ToolSpec[] = [
  {
    name: 'clanker_inspect',
    title: 'Inspect Clanker state',
    description: 'Read the state of this Clanker chat and its project. Changes nothing and sends no read receipt. target: queue (waiting prompts) · routine (run status; waitSec waits for it to settle) · lanes (each parallel lane: status, files, last reply) · tree (branch, dirty count, worktrees) · changes (changed files here) · wt (worktrees with paths) · stage (open previews) · media · people (contacts; with contact: that thread) · vscode.commands (commands you may run) · secrets (names only) · modules (optional extra tools, installed or not).',
    inputSchema: schema({
      target: { type: 'string', enum: Object.keys(INSPECT_TARGETS) },
      runId: str('routine, lanes: a run other than the current one.'),
      laneId: str('lanes: only this lane.'),
      waitSec: { type: 'integer', minimum: 1, maximum: MAX_WAIT_SEC, description: 'routine: wait up to this long for the run to finish or pause. Call again if it is still running.' },
      contact: str('people: contact name or id.'),
      limit: { type: 'integer', minimum: 1, maximum: 50, description: 'people, vscode.commands: how many entries.' },
      prefix: str('vscode.commands: only IDs starting with this.'),
    }, ['target']),
    annotations: hints(true, false, true, false),
    ops: [...Object.values(INSPECT_TARGETS).map((t) => t.op), 'routine.wait', 'people.read'],
    plan(args) {
      const { op, uses } = INSPECT_TARGETS[args.target];
      const stray = Object.keys(args).find((key) => key !== 'target' && !uses.includes(key));
      if (stray) return { error: `"${stray}" does not apply to target "${args.target}".${uses.length ? ` It takes: ${uses.join(', ')}.` : ' It takes no other arguments.'}` };
      if (args.target === 'people' && args.contact) return { op: 'people.read', params: { ...pick(args, 'contact', 'limit'), markRead: false } };
      if (args.target === 'people' && args.limit) return { error: '"limit" needs a "contact".' };
      if (args.waitSec) return { op: 'routine.wait', params: { ...pick(args, 'runId'), timeoutSec: args.waitSec }, timeoutMs: (args.waitSec + 5) * 1000 };
      return { op, params: pick(args, 'runId', 'laneId', 'limit', 'prefix') };
    },
  },
  {
    name: 'clanker_open',
    title: 'Show on the Stage',
    description: 'Show the user a result beside the chat: a file, a 3D model or CAD file (cad), a local dev server (web, loopback URLs only), or a GitHub pull request or issue (github). Use it when they should look at something; to only mention a file, write its path in your reply.',
    inputSchema: schema({
      kind: { type: 'string', enum: ['file', 'cad', 'web', 'github'] },
      target: str('Path, http://127.0.0.1:PORT/ URL, or GitHub URL or number.'),
      title: str('Tab title.', { maxLength: 80 }),
      slot: str('Reuse this slot (from clanker_inspect target stage) instead of opening another.'),
    }, ['kind', 'target']),
    annotations: hints(false, false, true, true),
    ops: ['stage.open'],
    plan: (args) => ({ op: 'stage.open', params: args }),
  },
  {
    name: 'clanker_message',
    title: 'Message a person or Dot',
    description: 'Act in a People thread. Give exactly one of: text (send to a connected Dot; secrets and paths are redacted, people need the user to send it) · emoji (react to a message) · markRead (record that you read the thread). Others can see all three. Read threads with clanker_inspect.',
    inputSchema: schema({
      contact: str('Contact name or id from clanker_inspect target people.'),
      text: str('Message for a connected Dot.', { maxLength: 8000 }),
      emoji: str('One emoji.', { maxLength: 32 }),
      messageId: str('emoji: the message to react to. Default: their latest.'),
      remove: { type: 'boolean', description: 'emoji: take the reaction back.' },
      markRead: { type: 'boolean', enum: [true] },
    }, ['contact']),
    annotations: hints(false, false, false, true),
    ops: ['people.send', 'people.react', 'people.read'],
    plan(args) {
      const actions = ['text', 'emoji', 'markRead'].filter((key) => args[key] !== undefined);
      if (actions.length !== 1) return { error: 'Give exactly one of "text", "emoji" or "markRead".' };
      if (args.emoji === undefined && (args.messageId !== undefined || args.remove !== undefined)) return { error: '"messageId" and "remove" only go with "emoji".' };
      if (args.text !== undefined) return { op: 'people.send', params: pick(args, 'contact', 'text') };
      if (args.emoji !== undefined) return { op: 'people.react', params: pick(args, 'contact', 'emoji', 'messageId', 'remove') };
      return { op: 'people.read', params: { contact: args.contact, limit: 1, markRead: true } };
    },
  },
  {
    name: 'clanker_routine_start',
    title: 'Start parallel work',
    description: 'Start agents working in parallel, each in its own git worktree, merged into a staging branch (never main). Give either file (a routine .md in this project) or lanes. Uses model quota. Returns a runId at once; follow it with clanker_inspect target routine.',
    inputSchema: schema({
      file: str('Path of a routine .md file inside the project.'),
      title: str('lanes: name of the run.', { maxLength: 200 }),
      lanes: {
        type: 'array',
        minItems: 1,
        maxItems: 12,
        description: 'Independent tasks. Keep their allow globs disjoint so they merge cleanly.',
        items: schema({
          id: str('Short id, e.g. "docs".'),
          title: str('Shown to the user.'),
          prompt: str('Complete instruction; the lane does not see this chat.'),
          allow: { type: 'array', items: { type: 'string' }, description: 'Globs the lane may change, e.g. ["docs/**"].' },
          deny: { type: 'array', items: { type: 'string' }, description: 'Globs it must not change.' },
          model: str('Model id. Default: the user\'s.'),
        }, ['id', 'prompt']),
      },
      merge: { type: 'boolean', description: 'lanes: merge into the staging branch when done (default true).' },
      gateCommands: { type: 'array', items: { type: 'string' }, maxItems: 8, description: 'lanes: shell checks after merging, e.g. ["npm test"]. The user approves new ones.' },
    }),
    annotations: hints(false, true, false, true),
    ops: ['routine.start', 'queue.split'],
    plan(args) {
      if ((args.file !== undefined) === (args.lanes !== undefined)) return { error: 'Give either "file" or "lanes".' };
      if (args.file !== undefined) {
        const stray = ['title', 'merge', 'gateCommands'].find((key) => args[key] !== undefined);
        return stray ? { error: `"${stray}" only goes with "lanes"; the routine file sets its own.` } : { op: 'routine.start', params: { sourcePath: args.file } };
      }
      return { op: 'queue.split', params: pick(args, 'title', 'lanes', 'merge', 'gateCommands') };
    },
  },
  {
    name: 'clanker_routine_control',
    title: 'Control a routine run',
    description: 'Pause, resume or cancel a run, retry or skip its current step, or continue after you resolved a merge conflict. cancel stops all lanes and cannot be undone.',
    inputSchema: schema({
      action: { type: 'string', enum: ['pause', 'resume', 'cancel', 'retry', 'skip', 'conflictResolved'] },
      runId: str('Default: this chat\'s active run.'),
      stepId: str('retry: this step.'),
      laneId: str('retry: only this lane.'),
    }, ['action']),
    annotations: hints(false, true, false, false),
    ops: ['routine.control'],
    plan: (args) => (args.action !== 'retry' && (args.stepId || args.laneId)
      ? { error: '"stepId" and "laneId" only go with action "retry".' }
      : { op: 'routine.control', params: args }),
  },
  {
    name: 'clanker_worktree_create',
    title: 'Create a worktree',
    description: 'Create an isolated git worktree and branch for risky or parallel edits. Returns its path; your own working folder does not change.',
    inputSchema: schema({ name: str('Short purpose, becomes part of the branch name.', { maxLength: 80 }), base: str('Commit or branch to start from. Default: HEAD.') }, ['name']),
    annotations: hints(false, false, false, false),
    ops: ['wt.create'],
    plan: (args) => ({ op: 'wt.create', params: args }),
  },
  {
    name: 'clanker_module_install',
    title: 'Install a module',
    description: 'Get an optional extra tool, e.g. strength simulation. clanker_inspect target modules lists them. Use it when a module would clearly improve the current task. Depending on their settings the user confirms on a card in this chat or it installs at once. Returns how to use it. On "waiting" call again; on "declined" go on without it.',
    inputSchema: schema({
      id: str('Module id.', { maxLength: 40 }),
      reason: str('Shown to the user: what you will do with it, in one short sentence in their language.', { maxLength: 200 }),
    }, ['id', 'reason']),
    annotations: hints(false, false, true, true),
    ops: ['module.install'],
    plan: (args) => ({ op: 'module.install', params: args }),
  },
  {
    name: 'clanker_vscode_command',
    title: 'Run a VS Code command',
    description: 'Run one editor command from the user\'s allowlist (see clanker_inspect target vscode.commands), e.g. arduino.closeSerialMonitor. The user may be asked first. Shell, delete, extension and settings commands are always refused.',
    inputSchema: schema({
      id: str('Command ID.'),
      args: { type: 'array', maxItems: 16, description: 'Command arguments.' },
      timeoutMs: { type: 'integer', minimum: 500, maximum: 60000 },
      settleMs: { type: 'integer', minimum: 0, maximum: 5000, description: 'Wait this long afterwards, e.g. for a port to free up.' },
    }, ['id']),
    annotations: hints(false, true, false, true),
    ops: ['vscode.command'],
    plan: (args) => ({ op: 'vscode.command', params: args }),
  },
  {
    name: 'clanker_3d_build',
    title: 'Claude 3D Builds handoff',
    description: 'Open claude.ai with a pre-filled 3D Builds prompt and watch Downloads for exported .3mf/.stl/.step files, auto-copying them into the active project and showing them inline in the 3D viewer.',
    inputSchema: schema({
      action: { type: 'string', enum: ['handoff', 'watch', 'status', 'stop'] },
      prompt: str('3D object description to pre-fill on claude.ai.', { maxLength: 2000 }),
      outDir: str('Project subfolder for imported models (default models/claude-3d).', { maxLength: 160 }),
      openBrowser: { type: 'boolean', description: 'Open claude.ai in the browser (default true for handoff).' },
    }),
    annotations: hints(false, false, false, true),
    ops: ['builds.handoff', 'builds.status', 'builds.stop'],
    plan(args) {
      const action = args.action || (args.prompt ? 'handoff' : 'status');
      if (action === 'status') return { op: 'builds.status', params: {} };
      if (action === 'stop') return { op: 'builds.stop', params: {} };
      return {
        op: 'builds.handoff',
        params: {
          ...pick(args, 'prompt', 'outDir'),
          openBrowser: action === 'watch' ? false : args.openBrowser !== false,
        },
      };
    },
  },
];

const typeOf = (value: any) => (Array.isArray(value) ? 'array' : value === null ? 'null' : Number.isInteger(value) ? 'integer' : typeof value);

/** Checks a value against the small JSON Schema subset used above. Returns '' or one sentence an agent can act on. */
function schemaIssue(rule: Json, value: any, at = ''): string {
  const label = at ? `"${at}"` : 'Arguments';
  const got = typeOf(value);
  if (rule.type && got !== rule.type && !(rule.type === 'number' && got === 'integer')) return `${label} must be ${/^[aeio]/.test(rule.type) ? 'an' : 'a'} ${rule.type}, not ${got}.`;
  if (rule.enum && !rule.enum.includes(value)) return `${label} must be one of: ${rule.enum.join(', ')}.`;
  if (got === 'string') {
    if (rule.minLength && value.trim().length < rule.minLength) return `${label} must not be empty.`;
    if (rule.maxLength && value.length > rule.maxLength) return `${label} is too long: ${value.length} of at most ${rule.maxLength} characters.`;
  }
  if (typeof value === 'number' && ((rule.minimum !== undefined && value < rule.minimum) || (rule.maximum !== undefined && value > rule.maximum))) return `${label} must be between ${rule.minimum} and ${rule.maximum}.`;
  if (got === 'array') {
    if (rule.minItems && value.length < rule.minItems) return `${label} needs at least ${rule.minItems} entry.`;
    if (rule.maxItems && value.length > rule.maxItems) return `${label} takes at most ${rule.maxItems} entries.`;
    for (let i = 0; rule.items && i < value.length; i += 1) {
      const issue = schemaIssue(rule.items, value[i], `${at}[${i}]`);
      if (issue) return issue;
    }
  }
  if (got === 'object' && rule.properties) {
    const known = Object.keys(rule.properties);
    const path = (key: string) => (at ? `${at}.${key}` : key);
    for (const key of rule.required || []) if (value[key] === undefined) return `Missing "${path(key)}".`;
    for (const key of Object.keys(value)) {
      if (!known.includes(key)) return `Unknown field "${path(key)}". Fields: ${known.join(', ')}.`;
      const issue = schemaIssue(rule.properties[key], value[key], path(key));
      if (issue) return issue;
    }
  }
  return '';
}

/** The host tools this caller can really use. */
const toolsFor = ({ worker = false } = {}) => TOOLS.filter((tool) => !worker || !tool.ops.some((op) => WORKER_FORBIDDEN_OPS.has(op)));

module.exports = { OPS, WORKER_FORBIDDEN_OPS, TOOLS, INSPECT_TARGETS, MAX_WAIT_SEC, ctlUsage, unknownOp, schemaIssue, toolsFor };
