'use strict';

// Validates the frozen Option A stdio NDJSON protocol schemas under `rust/protocol/schema/`,
// verifies all 13 provider golden fixtures, all 5 Codex `app-server` fixtures, and the
// synthetic ACP v1 fixture against the schemas and `rust/protocol/ACP-MAPPING.md`.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const PROTOCOL_DIR = path.join(REPO_ROOT, 'rust', 'protocol');
const SCHEMA_DIR = path.join(PROTOCOL_DIR, 'schema');
const ACP_MAPPING_PATH = path.join(PROTOCOL_DIR, 'ACP-MAPPING.md');
const PROVIDERS_FIXTURE_DIR = path.join(__dirname, 'fixtures', 'providers');
const CODEX_FIXTURE_DIR = path.join(__dirname, 'fixtures', 'codex-app-server');
const ACP_FIXTURE_DIR = path.join(__dirname, 'fixtures', 'acp');

// Load all frozen schemas keyed by filename for local `$ref` resolution.
const SCHEMAS = {};
for (const file of fs.readdirSync(SCHEMA_DIR).filter((name) => name.endsWith('.json')).sort()) {
  SCHEMAS[file] = JSON.parse(fs.readFileSync(path.join(SCHEMA_DIR, file), 'utf8'));
}

function jsonType(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function resolvePointer(doc, pointer) {
  if (!pointer || pointer === '#') return doc;
  const parts = pointer.replace(/^#\//, '').split('/').map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~'));
  let cur = doc;
  for (const part of parts) {
    if (cur == null || typeof cur !== 'object' || !(part in cur)) {
      throw new Error(`Unresolved JSON pointer ${pointer}`);
    }
    cur = cur[part];
  }
  return cur;
}

function resolveRef(ref, currentFile) {
  const [filePart, fragment] = ref.split('#');
  const targetFile = filePart || currentFile;
  const doc = SCHEMAS[targetFile];
  if (!doc) throw new Error(`Unknown referenced schema file: ${targetFile} (from ${ref})`);
  return { schema: resolvePointer(doc, fragment ? `#${fragment}` : '#'), file: targetFile };
}

/** Minimal strict Draft 2020-12 JSON Schema validator (zero external dependencies). */
function validateSchema(value, schema, currentFile, loc = '$') {
  const errors = [];
  if (typeof schema === 'boolean') {
    if (!schema) errors.push(`${loc}: disallowed by false schema`);
    return errors;
  }
  if (schema.$ref) {
    const target = resolveRef(schema.$ref, currentFile);
    errors.push(...validateSchema(value, target.schema, target.file, loc));
  }
  if ('const' in schema) {
    if (JSON.stringify(value) !== JSON.stringify(schema.const)) {
      errors.push(`${loc}: expected const ${JSON.stringify(schema.const)}, got ${JSON.stringify(value)}`);
    }
  }
  if (Array.isArray(schema.enum)) {
    const matched = schema.enum.some((entry) => JSON.stringify(entry) === JSON.stringify(value));
    if (!matched) errors.push(`${loc}: value ${JSON.stringify(value)} not in enum ${JSON.stringify(schema.enum)}`);
  }
  if (schema.type !== undefined) {
    const allowed = Array.isArray(schema.type) ? schema.type : [schema.type];
    const actual = jsonType(value);
    const matches = allowed.some((t) => (t === 'integer' ? typeof value === 'number' && Number.isInteger(value) : t === actual));
    if (!matches) errors.push(`${loc}: expected type ${allowed.join('|')}, got ${actual}`);
  }
  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) {
      errors.push(`${loc}: string length ${value.length} < minLength ${schema.minLength}`);
    }
    if (typeof schema.pattern === 'string' && !new RegExp(schema.pattern).test(value)) {
      errors.push(`${loc}: string ${JSON.stringify(value)} does not match /${schema.pattern}/`);
    }
  }
  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) {
      errors.push(`${loc}: number ${value} < minimum ${schema.minimum}`);
    }
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
      errors.push(`${loc}: array length ${value.length} < minItems ${schema.minItems}`);
    }
    if (schema.items) {
      for (let i = 0; i < value.length; i += 1) {
        errors.push(...validateSchema(value[i], schema.items, currentFile, `${loc}[${i}]`));
      }
    }
  }
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (!(key in value)) errors.push(`${loc}: missing required property ${JSON.stringify(key)}`);
      }
    }
    const props = schema.properties || {};
    for (const [key, propVal] of Object.entries(value)) {
      if (key in props) {
        errors.push(...validateSchema(propVal, props[key], currentFile, `${loc}.${key}`));
      } else if (schema.additionalProperties === false) {
        errors.push(`${loc}: unexpected additional property ${JSON.stringify(key)}`);
      } else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
        errors.push(...validateSchema(propVal, schema.additionalProperties, currentFile, `${loc}.${key}`));
      }
    }
  }
  if (Array.isArray(schema.allOf)) {
    for (let i = 0; i < schema.allOf.length; i += 1) {
      errors.push(...validateSchema(value, schema.allOf[i], currentFile, loc));
    }
  }
  if (Array.isArray(schema.anyOf)) {
    const branchErrors = schema.anyOf.map((branch) => validateSchema(value, branch, currentFile, loc));
    if (!branchErrors.some((errs) => errs.length === 0)) {
      errors.push(`${loc}: matched none of ${schema.anyOf.length} anyOf branches (${branchErrors[0].slice(0, 2).join('; ')})`);
    }
  }
  if (Array.isArray(schema.oneOf)) {
    const branchErrors = schema.oneOf.map((branch) => validateSchema(value, branch, currentFile, loc));
    const matches = branchErrors.filter((errs) => errs.length === 0).length;
    if (matches !== 1) {
      const sample = branchErrors.find((errs) => errs.length > 0)?.slice(0, 2).join('; ') || '';
      errors.push(`${loc}: expected exactly 1 oneOf match, got ${matches}${sample ? ` (sample error: ${sample})` : ''}`);
    }
  }
  if (schema.not) {
    if (validateSchema(value, schema.not, currentFile, loc).length === 0) {
      errors.push(`${loc}: matched forbidden 'not' schema`);
    }
  }
  return errors;
}

function assertValid(value, schemaFile, label = schemaFile) {
  const errors = validateSchema(value, SCHEMAS[schemaFile], schemaFile);
  assert.deepEqual(errors, [], `${label} failed ${schemaFile}: ${errors.join('\n')}`);
}

function assertInvalid(value, schemaFile, label = schemaFile) {
  const errors = validateSchema(value, SCHEMAS[schemaFile], schemaFile);
  assert.ok(errors.length > 0, `${label} unexpectedly passed ${schemaFile}`);
}

test('frozen protocol schemas and docs exist and all $refs resolve', () => {
  const expectedSchemas = [
    'capabilities.schema.json',
    'commands.schema.json',
    'envelope.schema.json',
    'events.schema.json',
    'handshake.schema.json',
    'routine-events.schema.json',
    'routine-run.schema.json',
    'routine.schema.json',
  ];
  assert.deepEqual(Object.keys(SCHEMAS), expectedSchemas);
  assert.ok(fs.existsSync(path.join(PROTOCOL_DIR, 'README.md')));
  assert.ok(fs.existsSync(ACP_MAPPING_PATH));

  const checkRefs = (node, file) => {
    if (!node || typeof node !== 'object') return;
    if (typeof node.$ref === 'string') resolveRef(node.$ref, file);
    for (const child of Object.values(node)) checkRefs(child, file);
  };
  for (const [file, doc] of Object.entries(SCHEMAS)) checkRefs(doc, file);

  // Also validate the golden routine fixture against routine.schema.json & routine-run.schema.json.
  const goldenRoutine = JSON.parse(fs.readFileSync(path.join(PROTOCOL_DIR, 'fixtures', 'routine', 'slice2-sample.expected.json'), 'utf8'));
  assertValid(goldenRoutine, 'routine.schema.json', 'golden slice2-sample.expected.json');
  const { createRunState } = require('../lib/routine-reducer.js');
  const sampleRun = createRunState({ runId: 'rtn_schema_1', routine: goldenRoutine, parentChatId: 'c1', repoRoot: '/repo', now: 1700000000000 });
  assertValid(sampleRun, 'routine-run.schema.json', 'createRunState output');
  assertValid({ type: 'routineSnapshot', chatId: 'c1', run: sampleRun }, 'routine-events.schema.json', 'routineSnapshot event');
});

test('canonical Host -> Core commands, capabilities, responses, and handshake validate', () => {
  const commands = [
    {
      v: 1, kind: 'cmd', id: 'c1', chatId: 'chat-1', turnId: 'turn-1',
      command: { type: 'start_turn', agent: 'claude', prompt: 'Hi', cwd: '/home/user/workspace', permissionMode: 'auto', interactive: true },
    },
    { v: 1, kind: 'cmd', chatId: 'chat-1', command: { type: 'stop_turn', mode: 'interrupt' } },
    { v: 1, kind: 'cmd', chatId: 'chat-1', command: { type: 'respond_approval', actionId: 'a1', outcome: 'selected', optionId: 'allow_once' } },
    { v: 1, kind: 'cmd', chatId: 'chat-1', command: { type: 'respond_approval', actionId: 'a2', outcome: 'cancelled' } },
    { v: 1, kind: 'cmd', chatId: 'chat-1', command: { type: 'respond_approval', actionId: 'a3', approved: true, always: true } },
    { v: 1, kind: 'cmd', chatId: 'chat-1', command: { type: 'respond_question', actionId: 'q1', answers: { 'Which target?': 'Unit tests' } } },
    { v: 1, kind: 'cmd', id: 'c2', command: { type: 'release_idle_warm' } },
    { v: 1, kind: 'cmd', id: 'c3', command: { type: 'active_pids' } },
    { v: 1, kind: 'cmd', id: 'c4', chatId: 'chat-1', command: { type: 'dispose_chat', chatId: 'chat-1' } },
    { v: 1, kind: 'cmd', id: 'c5', command: { type: 'shutdown', reason: 'extension_deactivate' } },
  ];
  for (const frame of commands) assertValid(frame, 'envelope.schema.json', `cmd:${frame.command.type}`);

  // All 5 agy_trajectory_read modes + reserved ACP capability names
  const agyReqs = [
    { method: 'agy_trajectory_read', params: { mode: 'question', conversationId: '00000000-0000-4000-8000-000000000001', stepIndex: 4 } },
    { method: 'agy_trajectory_read', params: { mode: 'thoughts', conversationId: '00000000-0000-4000-8000-000000000001', after: -1, before: 5 } },
    { method: 'agy_trajectory_read', params: { mode: 'context', conversationId: '00000000-0000-4000-8000-000000000001' } },
    { method: 'agy_trajectory_read', params: { mode: 'call_usage', conversationId: '00000000-0000-4000-8000-000000000001', afterIdx: 2 } },
    { method: 'agy_trajectory_read', params: { mode: 'latest_idx', conversationId: '00000000-0000-4000-8000-000000000001' } },
    { method: 'fs/read_text_file', params: { path: '/home/user/workspace/hello.txt' } },
    { method: 'fs/write_text_file', params: { path: '/home/user/workspace/hello.txt', content: 'hi' } },
    { method: 'terminal/create', params: { command: 'npm test', cwd: '/home/user/workspace' } },
  ];
  for (const req of agyReqs) {
    assertValid(req, 'capabilities.schema.json', `capability:${req.method}`);
    assertValid({ v: 1, kind: 'req', id: 'r1', chatId: 'chat-1', ...req }, 'envelope.schema.json', `req-envelope:${req.method}`);
  }

  // Responses
  assertValid({ v: 1, kind: 'res', id: 'r1', ok: true, result: { idx: 12 } }, 'envelope.schema.json', 'res:ok');
  assertValid({ v: 1, kind: 'res', id: 'r2', ok: false, error: { code: 'METHOD_NOT_IMPLEMENTED', message: 'fs/read_text_file is reserved for v0.5' } }, 'envelope.schema.json', 'res:err');

  // --version handshake
  assertValid({
    name: 'clanker-core',
    version: '0.4.0',
    protocolVersion: 1,
    providers: ['claude', 'codex', 'copilot', 'gemini'],
    capabilities: {
      hostRpc: ['agy_trajectory_read'],
      reservedHostRpc: [
        'fs/read_text_file',
        'fs/write_text_file',
        'terminal/create',
        'terminal/output',
        'terminal/wait_for_exit',
        'terminal/kill',
        'terminal/release',
      ],
      acpEvents: true,
      acpClient: false,
    },
  }, 'handshake.schema.json', 'handshake');
});

test('negative schema checks reject malformed commands, events, capabilities, and responses', () => {
  assertInvalid({ v: 1, kind: 'cmd', command: { type: 'respond_approval', actionId: 'a1' } }, 'envelope.schema.json', 'respond_approval without optionId or approved');
  assertInvalid({ type: 'approval_required', actionId: 'a1', options: [{ optionId: 'x', name: 'X', kind: 'bogus_kind' }] }, 'events.schema.json', 'bad approval option kind');
  assertInvalid({ method: 'agy_trajectory_read', params: { mode: 'unknown_mode', conversationId: 'abc' } }, 'capabilities.schema.json', 'bad agy_trajectory_read mode');
  assertInvalid({ v: 1, kind: 'res', id: 'r1', ok: true, result: {}, error: { code: 'X', message: 'Y' } }, 'envelope.schema.json', 'res with both result and error');
  assertInvalid({ v: 2, kind: 'cmd', command: { type: 'shutdown' } }, 'envelope.schema.json', 'wrong protocol version');
});

test('all 13 existing provider golden fixtures validate against frozen events.schema.json', () => {
  let count = 0;
  for (const provider of fs.readdirSync(PROVIDERS_FIXTURE_DIR, { withFileTypes: true }).filter((d) => d.isDirectory())) {
    for (const version of fs.readdirSync(path.join(PROVIDERS_FIXTURE_DIR, provider.name), { withFileTypes: true }).filter((d) => d.isDirectory())) {
      for (const file of fs.readdirSync(path.join(PROVIDERS_FIXTURE_DIR, provider.name, version.name)).filter((n) => n.endsWith('.expected.json'))) {
        count += 1;
        const full = path.join(PROVIDERS_FIXTURE_DIR, provider.name, version.name, file);
        const events = JSON.parse(fs.readFileSync(full, 'utf8'));
        for (let i = 0; i < events.length; i += 1) {
          assertValid(events[i], 'events.schema.json', `${provider.name}/${version.name}/${file}[${i}]`);
          assertValid({ v: 1, kind: 'event', chatId: 'chat-oracle', event: events[i] }, 'envelope.schema.json', `${file}[${i}] envelope`);
        }
      }
    }
  }
  assert.equal(count, 13, 'expected all 13 frozen provider fixtures');
});

test('all 5 Codex app-server fixtures validate against frozen events.schema.json', () => {
  const files = fs.readdirSync(CODEX_FIXTURE_DIR).filter((name) => name.endsWith('.json')).sort();
  assert.ok(files.length >= 5);
  for (const file of files) {
    const fixture = JSON.parse(fs.readFileSync(path.join(CODEX_FIXTURE_DIR, file), 'utf8'));
    for (let i = 0; i < fixture.expectedEvents.length; i += 1) {
      assertValid(fixture.expectedEvents[i], 'events.schema.json', `${file}.expectedEvents[${i}]`);
      assertValid({ v: 1, kind: 'event', chatId: 'chat-codex', event: fixture.expectedEvents[i] }, 'envelope.schema.json', `${file}.expectedEvents[${i}] envelope`);
    }
  }
});

test('synthetic ACP v1 fixture holds no personal data and maps 1-to-1 to frozen schemas and ACP-MAPPING.md', () => {
  const rawText = fs.readFileSync(path.join(ACP_FIXTURE_DIR, 'v1-session-lifecycle.jsonl'), 'utf8');
  const expectedText = fs.readFileSync(path.join(ACP_FIXTURE_DIR, 'v1-session-lifecycle.expected.json'), 'utf8');
  const leaks = [
    [/\/home\/(?!user\b)[a-z][\w.-]*/i, 'a home directory'],
    [/[A-Z]:\\Users\\(?!user\b)[^\\"\s]+/i, 'a Windows user folder'],
    [/\/Users\/(?!user\b)[a-z][\w.-]*/i, 'a macOS user folder'],
    [/[\w.+-]+@(?!example\.(com|org)\b)[\w-]+\.[\w.-]+/i, 'an email address'],
    [/\b(sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{20,}|ya29\.[\w.-]{20,}|eyJ[\w-]{20,}\.[\w-]{10,})/, 'a token'],
  ];
  for (const [pattern, what] of leaks) {
    assert.doesNotMatch(rawText, pattern, `ACP jsonl contains ${what}`);
    assert.doesNotMatch(expectedText, pattern, `ACP expected.json contains ${what}`);
  }
  const rawLines = rawText.split(/\r?\n/).filter(Boolean);
  const expected = JSON.parse(expectedText);
  const mappingDoc = fs.readFileSync(ACP_MAPPING_PATH, 'utf8');

  assert.equal(expected.wireMapping.length, rawLines.length, 'every line in the ACP fixture must have a mapping entry');

  const coveredEventIndices = new Set();
  const seenAcpMethods = new Set();
  const seenUpdateVariants = new Set();

  for (let i = 0; i < rawLines.length; i += 1) {
    const msg = JSON.parse(rawLines[i]);
    const mapEntry = expected.wireMapping[i];
    assert.equal(msg.jsonrpc, '2.0', `ACP line ${i + 1} must be JSON-RPC 2.0`);
    assert.equal(mapEntry.line, i + 1);
    assert.ok(['cmd', 'event', 'req', 'res', 'handshake', 'v0.5_gap'].includes(mapEntry.mappedKind), `invalid mappedKind on line ${i + 1}`);
    if (msg.method) {
      assert.equal(msg.method, mapEntry.acpMethod, `method mismatch on line ${i + 1}`);
      seenAcpMethods.add(msg.method);
    }
    if (msg.method === 'session/update') {
      const variant = msg.params?.update?.sessionUpdate;
      assert.ok(variant, `missing sessionUpdate on line ${i + 1}`);
      assert.equal(variant, mapEntry.acpVariant, `variant mismatch on line ${i + 1}`);
      seenUpdateVariants.add(variant);
    }
    if (Array.isArray(mapEntry.frozenFrames)) {
      for (const frame of mapEntry.frozenFrames) {
        assertValid(frame, 'envelope.schema.json', `ACP line ${i + 1} mapped frame`);
      }
    }
    if (Array.isArray(mapEntry.eventIndices)) {
      for (const idx of mapEntry.eventIndices) {
        assert.ok(idx >= 0 && idx < expected.events.length, `event index out of range on line ${i + 1}`);
        coveredEventIndices.add(idx);
      }
    }
  }

  // Every expected event is referenced by wireMapping and validates against frozen events.schema.json.
  assert.equal(coveredEventIndices.size, expected.events.length, 'every expected event must be mapped from an ACP line');
  for (let i = 0; i < expected.events.length; i += 1) {
    assertValid(expected.events[i], 'events.schema.json', `ACP expected.events[${i}]`);
    assertValid({ v: 1, kind: 'event', chatId: 'chat-acp-1', event: expected.events[i] }, 'envelope.schema.json', `ACP expected.events[${i}] envelope`);
  }

  // Every ACP method and session/update variant in the fixture is documented in ACP-MAPPING.md.
  for (const method of seenAcpMethods) {
    assert.ok(mappingDoc.includes(`\`${method}\``), `ACP-MAPPING.md is missing method ${method}`);
  }
  for (const variant of seenUpdateVariants) {
    assert.ok(mappingDoc.includes(`\`${variant}\``), `ACP-MAPPING.md is missing session/update variant ${variant}`);
  }

  // Also confirm every required ACP v1 lifecycle shape is exercised in the fixture.
  for (const reqMethod of ['initialize', 'session/new', 'session/prompt', 'session/update', 'session/request_permission', 'session/cancel']) {
    assert.ok(seenAcpMethods.has(reqMethod), `ACP fixture missing required method ${reqMethod}`);
  }
  for (const reqVariant of ['agent_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update', 'plan', 'current_mode_update', 'available_commands_update']) {
    assert.ok(seenUpdateVariants.has(reqVariant), `ACP fixture missing required update variant ${reqVariant}`);
  }
});
