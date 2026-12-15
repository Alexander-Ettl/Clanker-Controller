'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const vm = require('node:vm');
const { resolveMediaScriptPath } = require('../lib/webview-assets.ts');

const acpTools = require('../lib/acp-tools.ts');
const {
  ACP_TOOL_KINDS,
  UI_TOOL_KINDS,
  classifyAcpTool,
  displayNameForAcpTool,
  extractAcpToolDetails,
  formatAcpPlanAsTodo,
  formatAcpDiff,
  relativizePath,
} = acpTools;

test('UMD export works in browser <script> context without Node built-ins', () => {
  const compiled = resolveMediaScriptPath('acp-tools.js');
  const source = compiled
    ? fs.readFileSync(compiled.file, 'utf8')
    : Module.stripTypeScriptTypes(fs.readFileSync(path.join(__dirname, '..', 'webview-src', 'scripts', 'acp-tools.ts'), 'utf8'), { mode: 'strip' });
  const windowObj = {};
  const sandbox = { window: windowObj, globalThis: null };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox, { filename: 'acp-tools.js' });

  assert.ok(windowObj.ClankerAcpTools, 'window.ClankerAcpTools should be attached');
  assert.equal(typeof windowObj.ClankerAcpTools.classifyAcpTool, 'function');
  assert.equal(typeof windowObj.ClankerAcpTools.displayNameForAcpTool, 'function');
  assert.equal(typeof windowObj.ClankerAcpTools.extractAcpToolDetails, 'function');
  assert.equal(typeof windowObj.ClankerAcpTools.formatAcpPlanAsTodo, 'function');
  assert.equal(windowObj.ClankerAcpTools.classifyAcpTool('developer__shell', 'execute'), 'shell');
  assert.equal(windowObj.ClankerAcpTools.displayNameForAcpTool('mcp__github__list_prs'), 'MCP · github · list_prs');
});

test('exported kind catalogs contain all ACP v1 and Clanker UI kinds', () => {
  assert.deepEqual([...ACP_TOOL_KINDS], [
    'read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch', 'switch_mode', 'other',
  ]);
  for (const kind of [
    'shell', 'edit', 'delete', 'move', 'read', 'search', 'web', 'image',
    'agent', 'todo', 'plan', 'question', 'skill', 'think', 'mode', 'memory',
    'lsp', 'git', 'plug', 'task', 'schedule', 'monitor', 'stop', 'worktree',
    'remote', 'message', 'handback', 'other',
  ]) {
    assert.ok(UI_TOOL_KINDS.includes(kind), `missing UI kind: ${kind}`);
  }
});

test('classifyAcpTool: OpenCode toolset', () => {
  const cases = [
    ['bash', 'execute', 'shell'],
    ['read', 'read', 'read'],
    ['write', 'edit', 'edit'],
    ['edit', 'edit', 'edit'],
    ['patch', 'edit', 'edit'],
    ['multiedit', 'edit', 'edit'],
    ['grep', 'search', 'search'],
    ['glob', 'search', 'search'],
    ['list', 'read', 'read'],
    ['webfetch', 'fetch', 'web'],
    ['websearch', 'search', 'web'],
    ['todowrite', 'other', 'todo'],
    ['todoread', 'other', 'todo'],
    ['task', 'other', 'agent'],
    ['skill', 'other', 'skill'],
    ['question', 'other', 'question'],
    ['lsp', 'search', 'lsp'],
    ['batch', 'other', 'task'],
  ];
  for (const [name, acpKind, expected] of cases) {
    assert.equal(classifyAcpTool(name, acpKind), expected, `OpenCode ${name}`);
  }
});

test('classifyAcpTool: Block Goose namespaced toolset', () => {
  const cases = [
    ['developer__shell', 'execute', 'shell'],
    ['developer__text_editor', 'edit', 'edit'],
    ['developer__text_editor', 'read', 'read'],
    ['developer__text_editor', undefined, 'edit'],
    ['developer__image_processor', 'other', 'image'],
    ['developer__analyze', 'search', 'lsp'],
    ['computercontroller__web_scrape', 'fetch', 'web'],
    ['computercontroller__screenshot', 'other', 'image'],
    ['computercontroller__automation_script', 'execute', 'shell'],
    ['memory__remember', 'other', 'memory'],
    ['memory__retrieve', 'other', 'memory'],
    ['memory__remove', 'delete', 'memory'],
    ['memory__search', 'search', 'memory'],
    ['todo__todo_write', 'other', 'todo'],
    ['todo__todo_read', 'other', 'todo'],
    ['todo__delete', 'delete', 'todo'],
    ['extensionmanager__manage_extensions', 'other', 'plug'],
    ['extensionmanager__search_available_extensions', 'search', 'plug'],
    ['subagent', 'other', 'agent'],
    ['subagent__run', 'other', 'agent'],
    ['screen', 'other', 'image'],
    ['platform__manage_schedule', 'other', 'schedule'],
    ['chatrecall__search', 'other', 'memory'],
  ];
  for (const [name, acpKind, expected] of cases) {
    assert.equal(classifyAcpTool(name, acpKind), expected, `Goose ${name} (${acpKind})`);
  }
});

test('classifyAcpTool: Kimi CLI, Cline, Qwen Code / Gemini CLI, Mistral Vibe', () => {
  const cases = [
    // Kimi CLI
    ['Shell', 'execute', 'shell'],
    ['ReadFile', 'read', 'read'],
    ['ReadMediaFile', 'read', 'read'],
    ['WriteFile', 'edit', 'edit'],
    ['StrReplaceFile', 'edit', 'edit'],
    ['Glob', 'search', 'search'],
    ['Grep', 'search', 'search'],
    ['SearchWeb', 'search', 'web'],
    ['FetchURL', 'fetch', 'web'],
    ['SetTodoList', 'other', 'todo'],
    ['Task', 'other', 'agent'],
    ['AskUserQuestion', 'other', 'question'],
    ['Think', 'think', 'think'],
    // Cline
    ['execute_command', 'execute', 'shell'],
    ['read_file', 'read', 'read'],
    ['write_to_file', 'edit', 'edit'],
    ['replace_in_file', 'edit', 'edit'],
    ['search_files', 'search', 'search'],
    ['list_files', 'read', 'read'],
    ['list_code_definition_names', 'read', 'read'],
    ['browser_action', 'fetch', 'web'],
    ['use_mcp_tool', 'other', 'plug'],
    ['access_mcp_resource', 'other', 'plug'],
    ['ask_followup_question', 'other', 'question'],
    ['attempt_completion', 'other', 'handback'],
    ['new_task', 'other', 'agent'],
    ['plan_mode_respond', 'other', 'plan'],
    ['load_mcp_documentation', 'other', 'plug'],
    // Qwen Code / Gemini CLI
    ['run_shell_command', 'execute', 'shell'],
    ['read_many_files', 'read', 'read'],
    ['write_file', 'edit', 'edit'],
    ['replace', 'edit', 'edit'],
    ['list_directory', 'read', 'read'],
    ['search_file_content', 'search', 'search'],
    ['google_web_search', 'search', 'web'],
    ['web_fetch', 'fetch', 'web'],
    ['save_memory', 'other', 'memory'],
    ['write_todos', 'other', 'todo'],
    // Mistral Vibe
    ['search_replace', 'edit', 'edit'],
    ['todo', 'other', 'todo'],
    ['ask_user_question', 'other', 'question'],
  ];
  for (const [name, acpKind, expected] of cases) {
    assert.equal(classifyAcpTool(name, acpKind), expected, `tool ${name}`);
  }
});

test('classifyAcpTool: Kiro, Auggie, Amp, Factory Droid, Junie, Cursor, Codex, Claude, Copilot', () => {
  const cases = [
    // Kiro
    ['fs_read', 'read', 'read'],
    ['fsRead', 'read', 'read'],
    ['fs_write', 'edit', 'edit'],
    ['execute_bash', 'execute', 'shell'],
    ['use_subagent', 'other', 'agent'],
    ['todo_list', 'other', 'todo'],
    ['thinking', 'think', 'think'],
    ['knowledge', 'other', 'memory'],
    ['use_aws', 'other', 'plug'],
    // Auggie / Augment
    ['str-replace-editor', 'edit', 'edit'],
    ['str-replace-editor', 'read', 'read'],
    ['save-file', 'edit', 'edit'],
    ['remove-files', 'delete', 'delete'],
    ['launch-process', 'execute', 'shell'],
    ['codebase-retrieval', 'search', 'search'],
    ['view_range', 'read', 'read'],
    ['grep-search', 'search', 'search'],
    ['web-fetch', 'fetch', 'web'],
    ['web-search', 'search', 'web'],
    ['github-api', 'other', 'git'],
    ['diagnostics', 'other', 'lsp'],
    ['get_diagnostics', 'other', 'lsp'],
    // Amp
    ['oracle', 'other', 'agent'],
    ['librarian', 'other', 'agent'],
    ['finder', 'search', 'search'],
    ['mermaid', 'other', 'image'],
    ['read_web_page', 'fetch', 'web'],
    ['create_file', 'edit', 'edit'],
    ['edit_file', 'edit', 'edit'],
    // Factory Droid
    ['Execute', 'execute', 'shell'],
    ['LS', 'read', 'read'],
    ['Create', 'edit', 'edit'],
    ['ApplyPatch', 'edit', 'edit'],
    ['FetchUrl', 'fetch', 'web'],
    ['MCP:linear', 'other', 'plug'],
    // File ops / Git / Mode / MCP / Clanker specialized
    ['Delete', 'delete', 'delete'],
    ['Move', 'move', 'move'],
    ['Rename', 'move', 'move'],
    ['apply_patch', 'edit', 'edit'],
    ['find_files', 'search', 'search'],
    ['switch_mode', 'switch_mode', 'mode'],
    ['git_status', 'execute', 'git'],
    ['git_diff', 'read', 'git'],
    ['git:commit', 'execute', 'git'],
    ['mcp__github__create_issue', 'other', 'plug'],
    ['EnterWorktree', 'other', 'worktree'],
    ['TaskStop', 'other', 'stop'],
    ['Monitor', 'other', 'monitor'],
    ['RemoteTrigger', 'other', 'remote'],
    ['SendMessage', 'other', 'message'],
    ['SubagentHandback', 'other', 'handback'],
    ['manage_task', 'other', 'task'],
    ['schedule', 'other', 'schedule'],
  ];
  for (const [name, acpKind, expected] of cases) {
    assert.equal(classifyAcpTool(name, acpKind), expected, `tool ${name} (${acpKind})`);
  }
});

test('classifyAcpTool: ACP generic kind fallback & title fallback', () => {
  assert.equal(classifyAcpTool('custom_runner', 'execute'), 'shell');
  assert.equal(classifyAcpTool('custom_writer', 'edit'), 'edit');
  assert.equal(classifyAcpTool('custom_eraser', 'delete'), 'delete');
  assert.equal(classifyAcpTool('custom_mover', 'move'), 'move');
  assert.equal(classifyAcpTool('custom_reader', 'read'), 'read');
  assert.equal(classifyAcpTool('custom_finder', 'search'), 'search');
  assert.equal(classifyAcpTool('custom_reasoner', 'think'), 'think');
  assert.equal(classifyAcpTool('custom_fetcher', 'fetch'), 'web');
  assert.equal(classifyAcpTool('custom_switcher', 'switch_mode'), 'mode');
  assert.equal(classifyAcpTool('custom_mystery', 'other'), 'other');
  assert.equal(classifyAcpTool('', 'other', 'read_file: package.json'), 'read');
  assert.equal(classifyAcpTool('other', 'other', 'developer__shell: ls -la'), 'shell');
  assert.equal(classifyAcpTool(undefined, 'other', 'Running unit tests'), 'other');
  assert.equal(classifyAcpTool(undefined, 'execute', 'Running unit tests'), 'shell');
});

test('displayNameForAcpTool produces crisp labels across all tool kinds', () => {
  const cases = [
    ['bash', 'shell', 'Run'],
    ['developer__shell', 'shell', 'Run'],
    ['edit_file', 'edit', 'Edit'],
    ['remove-files', 'delete', 'Delete'],
    ['rename_file', 'move', 'Move'],
    ['read_file', 'read', 'View'],
    ['LS', 'read', 'List'],
    ['list_directory', 'read', 'List'],
    ['grep', 'search', 'Grep'],
    ['search_file_content', 'search', 'Grep'],
    ['glob', 'search', 'Glob'],
    ['find_files', 'search', 'Glob'],
    ['codebase-retrieval', 'search', 'Search'],
    ['webfetch', 'web', 'Web Fetch'],
    ['FetchURL', 'web', 'Web Fetch'],
    ['websearch', 'web', 'Web Search'],
    ['google_web_search', 'web', 'Web Search'],
    ['browser_action', 'web', 'Browser'],
    ['todowrite', 'todo', 'Todo'],
    ['update_steps', 'todo', 'Update To-Dos'],
    ['plan_mode_respond', 'plan', 'Plan'],
    ['Think', 'think', 'Think'],
    ['switch_mode', 'mode', 'Mode'],
    ['save_memory', 'memory', 'Memory'],
    ['get_diagnostics', 'lsp', 'Diagnostics'],
    ['lsp', 'lsp', 'LSP'],
    ['Task', 'agent', 'Subagent'],
    ['swarm', 'agent', 'Swarm'],
    ['AskUserQuestion', 'question', 'Question'],
    ['skill', 'skill', 'Load Skill'],
    ['git_diff', 'git', 'Git'],
    ['mcp__github__create_issue', 'plug', 'MCP · github · create_issue'],
    ['MCP:linear', 'plug', 'MCP · linear'],
    ['extensionmanager__manage_extensions', 'plug', 'Extensions'],
    ['mermaid', 'image', 'Diagram'],
    ['screen', 'image', 'Screenshot'],
    ['developer__image_processor', 'image', 'Image'],
    ['batch', 'task', 'Batch'],
    ['attempt_completion', 'handback', 'Complete'],
    ['custom_sql_query', 'other', 'Custom SQL Query'],
    ['other', 'other', 'Tool'],
  ];
  for (const [name, uiKind, expected] of cases) {
    assert.equal(displayNameForAcpTool(name, uiKind), expected, `display ${name}`);
  }
});

test('relativizePath handles POSIX, Windows, file:// URIs, and prefix traps safely', () => {
  assert.equal(relativizePath('/home/user/repo/src/a.js', '/home/user/repo'), 'src/a.js');
  assert.equal(relativizePath('/home/user/repo/src/a.js', '/home/user/repo/'), 'src/a.js');
  assert.equal(relativizePath('/home/user/repo2/src/a.js', '/home/user/repo'), '/home/user/repo2/src/a.js');
  assert.equal(relativizePath('/home/user/repo', '/home/user/repo'), '/home/user/repo');
  assert.equal(relativizePath('file:///home/user/repo/src/a%20b.js', '/home/user/repo'), 'src/a b.js');
  assert.equal(relativizePath('C:\\Dev\\repo\\src\\app.ts', 'c:\\Dev\\repo'), 'src/app.ts');
  assert.equal(relativizePath('file:///C:/Dev/repo/src/app.ts', 'C:\\Dev\\repo'), 'src/app.ts');
  assert.equal(relativizePath('src/app.ts', '/home/user/repo'), 'src/app.ts');
  assert.equal(relativizePath('', '/home/user/repo'), undefined);
});

test('extractAcpToolDetails: Claude-ACP _meta.claudeCode.toolName + shell summary + Edit diff synthesis', () => {
  const shellUpdate = {
    sessionUpdate: 'tool_call',
    toolCallId: 'call_bash_1',
    title: 'Run unit tests',
    kind: 'execute',
    status: 'in_progress',
    _meta: { claudeCode: { toolName: 'Bash' } },
    rawInput: { command: 'npm test', description: 'Run unit tests' },
    content: [{ type: 'terminal', terminalId: 'term_1' }],
  };
  const shellDetails = extractAcpToolDetails(shellUpdate, '/repo');
  assert.equal(shellDetails.toolName, 'Bash');
  assert.equal(shellDetails.uiKind, 'shell');
  assert.equal(shellDetails.displayName, 'Run');
  assert.equal(shellDetails.command, 'npm test');
  assert.equal(shellDetails.summary, 'Run unit tests');
  assert.deepEqual(shellDetails.terminalIds, ['term_1']);

  const editUpdate = {
    sessionUpdate: 'tool_call',
    toolCallId: 'call_edit_1',
    title: 'Edit src/app.js',
    kind: 'edit',
    status: 'completed',
    _meta: { claudeCode: { toolName: 'Edit' } },
    rawInput: {
      file_path: '/repo/src/app.js',
      old_string: 'const port = 3000;',
      new_string: 'const port = 8080;',
    },
  };
  const editDetails = extractAcpToolDetails(editUpdate, '/repo');
  assert.equal(editDetails.toolName, 'Edit');
  assert.equal(editDetails.uiKind, 'edit');
  assert.equal(editDetails.file, 'src/app.js');
  assert.equal(editDetails.command, 'src/app.js');
  assert.equal(editDetails.summary, undefined); // redundant with `Edit src/app.js`
  assert.equal(editDetails.diff, '-const port = 3000;\n+const port = 8080;');
});

test('extractAcpToolDetails: Goose developer__text_editor (view vs str_replace) & developer__shell rawOutput', () => {
  const viewDetails = extractAcpToolDetails({
    toolCallId: 'goose_1',
    title: 'developer__text_editor',
    kind: 'other',
    rawInput: { command: 'view', path: '/ws/lib/index.js' },
  }, '/ws');
  assert.equal(viewDetails.toolName, 'developer__text_editor');
  assert.equal(viewDetails.uiKind, 'read');
  assert.equal(viewDetails.displayName, 'View');
  assert.equal(viewDetails.file, 'lib/index.js');
  assert.equal(viewDetails.command, 'lib/index.js');

  const editDetails = extractAcpToolDetails({
    toolCallId: 'goose_2',
    title: 'developer__text_editor',
    kind: 'edit',
    rawInput: {
      command: 'str_replace',
      path: '/ws/lib/index.js',
      old_str: 'foo()',
      new_str: 'bar()',
    },
  }, '/ws');
  assert.equal(editDetails.uiKind, 'edit');
  assert.equal(editDetails.command, 'lib/index.js');
  assert.equal(editDetails.diff, '-foo()\n+bar()');

  const shellDone = extractAcpToolDetails({
    toolCallId: 'goose_3',
    name: 'developer__shell',
    kind: 'execute',
    status: 'completed',
    rawInput: { command: 'pytest -q' },
    rawOutput: { stdout: '12 passed', stderr: '1 warning', exitCode: 0 },
  }, '/ws');
  assert.equal(shellDone.output, '12 passed\n1 warning');
});

test('extractAcpToolDetails: OpenCode edit/multiedit/todowrite, Kimi StrReplaceFile, Cline SEARCH/REPLACE, Codex apply_patch', () => {
  // OpenCode edit (oldString / newString)
  const ocEdit = extractAcpToolDetails({
    name: 'edit',
    kind: 'edit',
    rawInput: { filePath: '/proj/a.ts', oldString: 'a = 1', newString: 'a = 2' },
  }, '/proj');
  assert.equal(ocEdit.file, 'a.ts');
  assert.equal(ocEdit.diff, '-a = 1\n+a = 2');

  // OpenCode multiedit
  const ocMulti = extractAcpToolDetails({
    name: 'multiedit',
    kind: 'edit',
    rawInput: {
      filePath: '/proj/b.ts',
      edits: [
        { oldString: 'x', newString: 'y' },
        { oldString: 'm', newString: 'n' },
      ],
    },
  }, '/proj');
  assert.equal(ocMulti.diff, '-x\n+y\n-m\n+n');

  // OpenCode todowrite
  const ocTodo = extractAcpToolDetails({
    name: 'todowrite',
    kind: 'other',
    rawInput: {
      todos: [
        { content: 'Read schema', status: 'completed' },
        { content: 'Write tests', status: 'in_progress' },
      ],
    },
  }, '/proj');
  assert.equal(ocTodo.uiKind, 'todo');
  assert.equal(ocTodo.command, 'Write tests (2/2)');
  assert.equal(ocTodo.output, '✓ Read schema\n▸ Write tests');

  // Kimi StrReplaceFile ({ path, edit: { old, new } })
  const kimiEdit = extractAcpToolDetails({
    name: 'StrReplaceFile',
    kind: 'edit',
    rawInput: { path: '/proj/main.py', edit: { old: 'print(1)', new: 'print(2)' } },
  }, '/proj');
  assert.equal(kimiEdit.file, 'main.py');
  assert.equal(kimiEdit.diff, '-print(1)\n+print(2)');

  // Cline replace_in_file (<<<<<<< SEARCH ... ======= ... >>>>>>> REPLACE)
  const clineEdit = extractAcpToolDetails({
    title: 'replace_in_file: src/ui.tsx',
    kind: 'edit',
    rawInput: {
      path: 'src/ui.tsx',
      diff: '<<<<<<< SEARCH\nconst x = 1;\n=======\nconst x = 2;\n>>>>>>> REPLACE',
    },
  }, '/proj');
  assert.equal(clineEdit.toolName, 'replace_in_file');
  assert.equal(clineEdit.diff, '-const x = 1;\n+const x = 2;');

  // Codex apply_patch (*** Begin Patch)
  const codexPatch = extractAcpToolDetails({
    name: 'apply_patch',
    kind: 'edit',
    rawInput: {
      patch: [
        '*** Begin Patch',
        '*** Update File: src/server.js',
        '@@',
        ' const a = 1;',
        '-const b = 2;',
        '+const b = 3;',
        '*** End Patch',
      ].join('\n'),
    },
  }, '/proj');
  assert.equal(codexPatch.file, 'src/server.js');
  assert.equal(codexPatch.diff, ' const a = 1;\n-const b = 2;\n+const b = 3;');
});

test('extractAcpToolDetails: move, read_many_files, search_files, argv commands, content blocks, and output dedupe', () => {
  const moveDetails = extractAcpToolDetails({
    name: 'move_file',
    kind: 'move',
    rawInput: { old_path: '/proj/src/old.js', new_path: '/proj/src/new.js' },
  }, '/proj');
  assert.equal(moveDetails.uiKind, 'move');
  assert.equal(moveDetails.displayName, 'Move');
  assert.equal(moveDetails.file, 'src/new.js');
  assert.equal(moveDetails.command, 'src/old.js → src/new.js');

  const multiRead = extractAcpToolDetails({
    name: 'read_many_files',
    kind: 'read',
    rawInput: { paths: ['/proj/a.js', '/proj/b.js', '/proj/c.js'] },
  }, '/proj');
  assert.equal(multiRead.file, 'a.js');
  assert.equal(multiRead.command, 'a.js (+2)');

  const clineSearch = extractAcpToolDetails({
    name: 'search_files',
    kind: 'search',
    rawInput: { regex: 'TODO:', path: '/proj/src' },
  }, '/proj');
  assert.equal(clineSearch.command, 'TODO: in src');

  const argvShell = extractAcpToolDetails({
    name: 'exec_command',
    kind: 'execute',
    rawInput: { command: ['git', 'commit', '-m', 'hello world'] },
  }, '/proj');
  assert.equal(argvShell.command, 'git commit -m "hello world"');

  // Rich content blocks: text, resource, resource_link, wrapped & direct image, explicit diff, terminal
  const rich = extractAcpToolDetails({
    toolCallId: 'rich_1',
    name: 'edit',
    kind: 'edit',
    locations: [{ path: '/proj/src/foo.js', line: 42 }, { path: '', line: -1 }],
    content: [
      { type: 'content', content: { type: 'text', text: 'Updated file' } },
      { type: 'content', content: { type: 'resource', resource: { uri: 'file:///proj/a.txt', text: 'embedded text' } } },
      { type: 'content', content: { type: 'resource_link', uri: 'https://docs.example.com', title: 'Docs' } },
      { type: 'content', content: { type: 'image', data: 'AAA', mimeType: 'image/png' } },
      { type: 'image', data: 'BBB', mimeType: 'image/webp' },
      { type: 'diff', path: '/proj/src/foo.js', oldText: 'old\n', newText: 'new\n' },
      { type: 'terminal', terminalId: 'term_a' },
      { type: 'terminal', terminalId: 'term_a' },
    ],
    rawOutput: 'Updated file',
  }, '/proj');

  assert.deepEqual(rich.locations, [{ path: '/proj/src/foo.js', line: 42 }]);
  assert.equal(rich.file, 'src/foo.js');
  assert.equal(rich.diff, '-old\n+new');
  assert.deepEqual(rich.terminalIds, ['term_a']);
  assert.equal(rich.images.length, 2);
  assert.deepEqual(rich.images[0], { data: 'AAA', mime: 'image/png', mediaType: 'image/png' });
  assert.deepEqual(rich.images[1], { data: 'BBB', mime: 'image/webp', mediaType: 'image/webp' });
  assert.equal(rich.output, 'Updated file\nembedded text\nDocs (https://docs.example.com)');
});

test('extractAcpToolDetails: new file write synthesizes + diff, rawOutput non-zero exit fallback', () => {
  const created = extractAcpToolDetails({
    name: 'write_file',
    kind: 'edit',
    rawInput: { file_path: '/proj/hello.txt', content: 'line1\nline2\n' },
  }, '/proj');
  assert.equal(created.diff, '+line1\n+line2');

  const failedShell = extractAcpToolDetails({
    name: 'bash',
    kind: 'execute',
    rawInput: { command: 'false' },
    rawOutput: { stdout: '', stderr: '', exitCode: 1 },
  }, '/proj');
  assert.equal(failedShell.output, 'Exit code 1');
});

test('formatAcpPlanAsTodo converts ACP plan entries to Clanker update_steps checklist format', () => {
  const active = formatAcpPlanAsTodo([
    { content: 'Inspect bridge', priority: 'high', status: 'completed' },
    { content: 'Build normalizer', priority: 'medium', status: 'in_progress' },
    { content: 'Run tests', priority: 'low', status: 'pending' },
  ]);

  assert.equal(active.name, 'update_steps');
  assert.equal(active.uiKind, 'todo');
  assert.equal(active.displayName, 'Update To-Dos');
  assert.equal(active.label, 'Build normalizer (2/3)');
  assert.equal(active.text, '✓ Inspect bridge\n▸ Build normalizer\n○ Run tests');
  assert.deepEqual(active.counts, { total: 3, done: 1, active: 1, pending: 1 });
  assert.equal(active.steps[0].priority, 'high');
  assert.equal(active.steps[1].status, 'in_progress');

  const allDone = formatAcpPlanAsTodo([
    { title: 'Step A', completed: true },
    { step: 'Step B', status: 'done' },
  ]);
  assert.equal(allDone.label, 'All 2 to-dos done');
  assert.equal(allDone.text, '✓ Step A\n✓ Step B');

  const withPriority = formatAcpPlanAsTodo(
    [{ content: 'Ship fix', priority: 'high', status: 'pending' }],
    { includePriority: true },
  );
  assert.equal(withPriority.text, '○ Ship fix [high]');

  const empty = formatAcpPlanAsTodo(null);
  assert.equal(empty.label, '');
  assert.equal(empty.text, '');
  assert.deepEqual(empty.counts, { total: 0, done: 0, active: 0, pending: 0 });
});

test('formatAcpDiff handles additions, deletions, and context cleanly', () => {
  assert.equal(formatAcpDiff('', 'hello\nworld\n'), '+hello\n+world');
  assert.equal(formatAcpDiff('hello\nworld\n', ''), '-hello\n-world');
  assert.equal(
    formatAcpDiff('a\nb\nc\nd\ne\n', 'a\nb\nX\nd\ne\n'),
    ' a\n b\n-c\n+X\n d\n e',
  );
});
