// @ts-check
'use strict';

/**
 * Shared ACP v1 tool normalization, classification, display naming, detail extraction,
 * and plan-to-todo conversion for Clanker Controller.
 *
 * Works identically in Node (`require('./acp-tools.js')`) and the webview (`window.ClankerAcpTools`)
 * with zero Node built-in dependencies so `lib/acp-bridge.js` and `media/main.js` share one
 * source of truth across all major ACP v1 agents (OpenCode, Goose, Kimi CLI, Cline, Qwen Code,
 * Gemini CLI, Mistral Vibe, Kiro CLI, Auggie/Augment, Amp, Factory Droid, Cursor Agent,
 * JetBrains Junie, Docker cagent, Pi, Claude-ACP, Codex-ACP, Copilot-ACP).
 */
(() => {
  /**
   * @typedef {'read' | 'edit' | 'delete' | 'move' | 'search' | 'execute' | 'think' | 'fetch' | 'switch_mode' | 'other'} AcpToolKind
   * @typedef {'shell' | 'edit' | 'delete' | 'move' | 'read' | 'search' | 'web' | 'image' | 'agent' | 'todo' | 'plan' | 'question' | 'skill' | 'think' | 'mode' | 'memory' | 'lsp' | 'git' | 'plug' | 'task' | 'schedule' | 'monitor' | 'stop' | 'worktree' | 'remote' | 'message' | 'handback' | 'other'} UiToolKind
   * @typedef {{ path: string, line?: number }} AcpLocation
   * @typedef {{ data: string, mime?: string, mediaType?: string }} AcpImageBlock
   * @typedef {{ title: string, status: 'done' | 'in_progress' | 'pending', rawStatus: string, priority?: 'high' | 'medium' | 'low' }} TodoStep
   * @typedef {{
   *   name: 'update_steps',
   *   uiKind: 'todo',
   *   displayName: 'Update To-Dos',
   *   label: string,
   *   text: string,
   *   steps: TodoStep[],
   *   counts: { total: number, done: number, active: number, pending: number },
   * }} FormattedPlanTodo
   * @typedef {{
   *   toolName: string,
   *   acpKind: AcpToolKind | undefined,
   *   uiKind: UiToolKind,
   *   displayName: string,
   *   command: string | undefined,
   *   file: string | undefined,
   *   summary: string | undefined,
   *   output: string,
   *   diff: string,
   *   images: AcpImageBlock[],
   *   terminalIds: string[],
   *   locations: AcpLocation[] | undefined,
   *   todo?: FormattedPlanTodo,
   * }} AcpToolDetails
   */

  /** @type {ReadonlyArray<AcpToolKind>} */
  const ACP_TOOL_KINDS = Object.freeze([
    'read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch', 'switch_mode', 'other',
  ]);
  const ACP_TOOL_KIND_SET = new Set(/** @type {readonly string[]} */ (ACP_TOOL_KINDS));

  /** @type {ReadonlyArray<UiToolKind>} */
  const UI_TOOL_KINDS = Object.freeze([
    'shell', 'edit', 'delete', 'move', 'read', 'search', 'web', 'image',
    'agent', 'todo', 'plan', 'question', 'skill', 'think', 'mode', 'memory',
    'lsp', 'git', 'plug', 'task', 'schedule', 'monitor', 'stop', 'worktree',
    'remote', 'message', 'handback', 'other',
  ]);

  /** @type {Readonly<Record<AcpToolKind, UiToolKind>>} */
  const ACP_KIND_TO_UI = Object.freeze({
    execute: 'shell',
    edit: 'edit',
    delete: 'delete',
    move: 'move',
    read: 'read',
    search: 'search',
    think: 'think',
    fetch: 'web',
    switch_mode: 'mode',
    other: 'other',
  });

  // Editor tools that perform multiple actions (view/create/str_replace/insert/delete) depending on
  // `rawInput.command` and ACP `kind`.
  const MULTI_MODE_EDITOR_RE = /^(?:strreplaceeditor|texteditor)$/i;

  // Compact alphanumeric canonical patterns (matched after lowercasing and stripping `_` / `-` / spaces).
  const SHELL_RE = /^(?:bash|powershell|pwsh|shell|sh|zsh|cmd|terminal|execute|exec|runcommand|runshellcommand|runterminalcommand|runterminalcmd|runinterminal|runscript|runtests|commandexecution|execcommand|shellcommand|localshell|executecommand|executebash|executeshell|launchprocess|writeprocess|automationscript|systemshell|(?:read|write|list)(?:bash|powershell))$/;
  const DELETE_RE = /^(?:delete|deletefile|deletefiles|removefile|removefiles|unlink|rm|fsdelete|erasefile)$/;
  const MOVE_RE = /^(?:move|movefile|movefiles|mv|rename|renamefile|fsmove|fsrename)$/;
  const EDIT_RE = /^(?:edit|editfile|write|writefile|writetofile|create|createfile|savefile|patch|applypatch|multiedit|notebookedit|replace|replaceinfile|strreplace|strreplacefile|strreplaceeditor|searchreplace|texteditor|fswrite|fsappend|filechange|inserttext|appendfile|undoedit|(?:multi)?replacefilecontent)$/;
  const READ_RE = /^(?:read|readfile|readfiles|readmanyfiles|readmediafile|view|viewfile|viewfileoutline|viewcodeitem|viewcontent|viewrange|fsread|getfilecontents|openfile|cat|list|ls|listdir|listdirectory|listfiles|listcodedefinitionnames)$/;
  const SEARCH_RE = /^(?:glob|grep|grepsearch|findbyname|searchinfile|searchfilecontent|searchfiles|findfile|findfiles|filesearch|searchcode|codesearch|codebasesearch|codebaseretrieval|semanticsearch|textsearch|symbolsearch|finder|ripgrep|rg|search)$/;
  const WEB_RE = /^(?:webfetch|websearch|searchweb|googlewebsearch|remotewebsearch|fetchurl|fetch|readurlcontent|readwebpage|readbrowserpage|browserpage|browsersubagent|browseraction|openbrowserurl|openurl|webscrape|httprequest)$/;
  const IMAGE_RE = /^(?:generateimage|imagegenerate|createimage|editimage|imageprocessor|screen|screenshot|takescreenshot|screencapture|mermaid|rendermermaid|diagram)$/;
  const AGENT_RE = /^(?:agent|task|subagent|usesubagent|invokesubagent|managesubagents|definesubagent|dispatchagent|newtask|swarm|runworkflow|oracle|librarian|handoff)$/;
  const TODO_RE = /^(?:todo|todos|todowrite|todoread|todolist|settodolist|writetodos|readtodos|updatesteps|updateplan|updatetodo|taskcreate|taskupdate|tasklist|taskget)$/;
  const PLAN_RE = /^(?:plan|enterplanmode|exitplanmode|planmoderespond|createplan|presentplan)$/;
  const QUESTION_RE = /^(?:question|askquestion|askuser|askuserquestion|askfollowupquestion|requestuserinput|promptuser|clarify)$/;
  const SKILL_RE = /^(?:skill|loadskill|useskill|readskill)$/;
  const THINK_RE = /^(?:think|thinking|sequentialthinking|reason|reflect)$/;
  const MODE_RE = /^(?:switchmode|setmode|changemode|togglemode)$/;
  const MEMORY_RE = /^(?:memory|savememory|recallmemory|getmemory|deletememory|searchmemory|storememory|readmemory|writememory|remember|recall|knowledge|chatrecall)$/;
  const LSP_RE = /^(?:lsp|diagnostics|getdiagnostics|geterrors|codeintelligence|gotodefinition|findreferences|hover|documentsymbols|workspacesymbols|callhierarchy|typehierarchy|analyze)$/;
  const GIT_RE = /^(?:gitstatus|gitdiff|gitlog|gitcommit|gitblame|gitbranch|gitcheckout|gitpush|gitpull|gitshow|gitstash|gitadd|gitreset|githubapi)$/;
  const PLUG_RE = /^(?:toolsearch|listmcpresources|readmcpresource|usemcptool|accessmcpresource|loadmcpdocumentation|useaws)$/;
  const TASK_RE = /^(?:managetask|batch)$/;
  const HANDBACK_RE = /^(?:subagenthandback|handback|attemptcompletion)$/;
  const MESSAGE_RE = /^(?:sendmessage|pushnotification)$/;
  const SCHEDULE_RE = /^(?:schedule|schedulewakeup|croncreate|crondelete|cronlist|manageschedule)$/;
  const MONITOR_RE = /^(?:monitor|bashoutput|taskoutput|readprocess|waitprocess)$/;
  const STOP_RE = /^(?:taskstop|killshell|killbash|killprocess|stopprocess)$/;
  const WORKTREE_RE = /^(?:enterworktree|exitworktree)$/;
  const REMOTE_RE = /^(?:remotetrigger)$/;

  // Display-name sub-category matchers (after stripping namespace and separators).
  const LIST_DISPLAY_RE = /^(?:list|ls|listdir|listdirectory|listfiles|listcodedefinitionnames)$/;
  const GREP_DISPLAY_RE = /^(?:grep|grepsearch|searchinfile|searchfilecontent|ripgrep|rg|textsearch)$/;
  const GLOB_DISPLAY_RE = /^(?:glob|findbyname|findfile|findfiles|filesearch)$/;
  const WEB_SEARCH_DISPLAY_RE = /^(?:websearch|searchweb|googlewebsearch|remotewebsearch)$/;
  const BROWSER_DISPLAY_RE = /^(?:browseraction|readbrowserpage|browserpage|browsersubagent)$/;
  const DIAGNOSTICS_DISPLAY_RE = /^(?:diagnostics|getdiagnostics|geterrors)$/;
  const SCREENSHOT_DISPLAY_RE = /^(?:screen|screenshot|takescreenshot|screencapture)$/;
  const DIAGRAM_DISPLAY_RE = /^(?:mermaid|rendermermaid|diagram)$/;

  /** @type {Readonly<Record<string, UiToolKind>>} */
  const NAMESPACE_FALLBACK_KIND = Object.freeze({
    todo: 'todo',
    memory: 'memory',
    chatrecall: 'memory',
    extensionmanager: 'plug',
    mcp: 'plug',
    subagent: 'agent',
    git: 'git',
    github: 'git',
    lsp: 'lsp',
    schedule: 'schedule',
    browser: 'web',
    fetch: 'web',
  });

  /** @param {string} value */
  function compactName(value) {
    return String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  }

  /**
   * Parses a tool name into `{ raw, namespace, base, isMcp, mcpServer, mcpTool }`.
   * Handles `mcp__server__tool`, `MCP:server:tool`, Goose `developer__shell`,
   * dot/colon namespaces (`container.exec`, `git:status`, `lsp:hover`).
   * @param {string} rawName
   */
  function parseToolName(rawName) {
    const raw = String(rawName || '').trim();
    if (!raw) {
      return { raw: '', namespace: '', base: '', isMcp: false, mcpServer: '', mcpTool: '' };
    }

    const mcpDouble = /^mcp__([^_]+(?:_[^_]+)*)(?:__(.+))?$/i.exec(raw);
    if (mcpDouble) {
      return {
        raw,
        namespace: 'mcp',
        base: mcpDouble[2] || mcpDouble[1],
        isMcp: true,
        mcpServer: mcpDouble[1],
        mcpTool: mcpDouble[2] || '',
      };
    }

    const mcpColon = /^mcp:([^:]+)(?::(.+))?$/i.exec(raw);
    if (mcpColon) {
      return {
        raw,
        namespace: 'mcp',
        base: mcpColon[2] || mcpColon[1],
        isMcp: true,
        mcpServer: mcpColon[1],
        mcpTool: mcpColon[2] || '',
      };
    }

    const dunder = /^([a-z0-9-]+)__(.+)$/i.exec(raw);
    if (dunder) {
      return {
        raw,
        namespace: dunder[1].toLowerCase(),
        base: dunder[2],
        isMcp: false,
        mcpServer: '',
        mcpTool: '',
      };
    }

    const sep = /^([a-z0-9_-]+)[:.]([a-z0-9_.-]+)$/i.exec(raw);
    if (sep) {
      return {
        raw,
        namespace: sep[1].toLowerCase(),
        base: sep[2],
        isMcp: false,
        mcpServer: '',
        mcpTool: '',
      };
    }

    return { raw, namespace: '', base: raw, isMcp: false, mcpServer: '', mcpTool: '' };
  }

  /**
   * Validates an ACP `ToolKind` value.
   * @param {unknown} raw
   * @returns {AcpToolKind | undefined}
   */
  function normalizeAcpKind(raw) {
    if (typeof raw !== 'string') return undefined;
    const lower = raw.trim().toLowerCase();
    return ACP_TOOL_KIND_SET.has(lower) ? /** @type {AcpToolKind} */ (lower) : undefined;
  }

  /**
   * Classifies a compact tool token (without namespace) against known agent tool patterns.
   * @param {string} compact
   * @param {AcpToolKind | undefined} acpKind
   * @returns {UiToolKind | null}
   */
  function matchCompactTool(compact, acpKind) {
    if (!compact || compact === 'other' || compact === 'tool' || compact === 'unknown') return null;

    // Multi-mode editor tools honor ACP `read` / `delete` / `move` hints when provided.
    if (MULTI_MODE_EDITOR_RE.test(compact)) {
      if (acpKind === 'read') return 'read';
      if (acpKind === 'delete') return 'delete';
      if (acpKind === 'move') return 'move';
      return 'edit';
    }

    if (TASK_RE.test(compact)) return 'task';
    if (HANDBACK_RE.test(compact)) return 'handback';
    if (MESSAGE_RE.test(compact)) return 'message';
    if (SKILL_RE.test(compact)) return 'skill';
    if (QUESTION_RE.test(compact)) return 'question';
    if (TODO_RE.test(compact)) return 'todo';
    if (PLAN_RE.test(compact)) return 'plan';
    if (THINK_RE.test(compact)) return 'think';
    if (MODE_RE.test(compact)) return 'mode';
    if (MEMORY_RE.test(compact)) return 'memory';
    if (SCHEDULE_RE.test(compact)) return 'schedule';
    if (MONITOR_RE.test(compact)) return 'monitor';
    if (STOP_RE.test(compact)) return 'stop';
    if (WORKTREE_RE.test(compact)) return 'worktree';
    if (REMOTE_RE.test(compact)) return 'remote';
    if (PLUG_RE.test(compact)) return 'plug';
    if (IMAGE_RE.test(compact)) return 'image';
    if (GIT_RE.test(compact)) return 'git';
    if (LSP_RE.test(compact)) return 'lsp';
    if (WEB_RE.test(compact)) return 'web';
    if (DELETE_RE.test(compact)) return 'delete';
    if (MOVE_RE.test(compact)) return 'move';
    if (SHELL_RE.test(compact)) return 'shell';
    if (EDIT_RE.test(compact)) return 'edit';
    if (READ_RE.test(compact)) return 'read';
    if (SEARCH_RE.test(compact)) return 'search';
    if (AGENT_RE.test(compact)) return 'agent';
    return null;
  }

  /**
   * Attempts to recover a programmatic tool name embedded in a `title` string.
   * Handles `"read_file: package.json"`, `"developer__shell (ls)"`, `"Read src/a.js"`, `"bash"`.
   * Avoids mistaking natural-language sentences (`"Running unit tests"`) for tool names.
   * @param {string | undefined} title
   * @returns {string | undefined}
   */
  function extractToolNameFromTitle(title) {
    const text = String(title || '').trim();
    if (!text) return undefined;

    // Form 1: Explicit delimiter prefix (`read_file: foo`, `developer__shell (ls)`, `mcp__gh__pr: ...`).
    const prefixMatch = /^([A-Za-z][A-Za-z0-9_.:-]{1,63})\s*(?::|\()/.exec(text);
    if (prefixMatch) {
      const candidate = prefixMatch[1];
      const parsed = parseToolName(candidate);
      if (parsed.isMcp || parsed.namespace || matchCompactTool(compactName(parsed.base), undefined)) {
        return candidate;
      }
      if (/[_-]/.test(candidate)) return candidate;
    }

    // Form 2: Entire title is a single programmatic identifier (`bash`, `ReadFile`, `developer__shell`).
    if (/^[A-Za-z][A-Za-z0-9_.:-]{1,63}$/.test(text)) {
      const parsed = parseToolName(text);
      if (parsed.isMcp || parsed.namespace || matchCompactTool(compactName(parsed.base), undefined)) {
        return text;
      }
    }

    // Form 3: Known tool name followed by space + target (`Read src/app.js`, `Grep "foo"`, `Bash npm test`).
    const leadWord = /^([A-Za-z][A-Za-z0-9_.:-]{1,63})\s+\S/.exec(text);
    if (leadWord) {
      const candidate = leadWord[1];
      const parsed = parseToolName(candidate);
      if (parsed.isMcp || parsed.namespace || matchCompactTool(compactName(parsed.base), undefined)) {
        return candidate;
      }
    }

    return undefined;
  }

  /**
   * Maps ANY agent's tool name + ACP `kind` + optional `title` into Clanker's rich UI tool kind.
   * @param {string | undefined} name
   * @param {string | undefined} [acpKind]
   * @param {string | undefined} [title]
   * @returns {UiToolKind}
   */
  function classifyAcpTool(name, acpKind, title) {
    const validAcpKind = normalizeAcpKind(acpKind);
    const raw = String(name || '').trim();

    if (raw) {
      const parsed = parseToolName(raw);
      if (parsed.isMcp) return 'plug';

      // Explicit prefix families (git_*, git-*, lsp_*, browser_*, mcp_*)
      if (/^git(?:[_:-]|__)/i.test(raw)) return 'git';
      if (/^lsp(?:[_:-]|__)/i.test(raw)) return 'lsp';
      if (/^browser(?:[_:-]|__)/i.test(raw)) return 'web';

      // Extension-scoped tools (Goose `developer__shell`, `todo__todo_write`, `memory__search`, `computercontroller__web_scrape`, etc.)
      if (parsed.namespace) {
        // Domain-specific namespaces (`memory__*`, `todo__*`, `extensionmanager__*`, `subagent__*`, `git__*`, `lsp__*`, etc.)
        // own generic sub-verbs like `search`, `read`, `write`, `delete`.
        const nsKind = NAMESPACE_FALLBACK_KIND[parsed.namespace];
        if (nsKind) return nsKind;
        // Container namespaces (`developer__*`, `computercontroller__*`, `platform__*`, `container.*`, etc.)
        // classify by their concrete base tool name.
        const baseMatch = matchCompactTool(compactName(parsed.base), validAcpKind);
        if (baseMatch) return baseMatch;
        if (parsed.namespace === 'computercontroller') return validAcpKind ? ACP_KIND_TO_UI[validAcpKind] : 'shell';
      }

      const direct = matchCompactTool(compactName(parsed.base), validAcpKind);
      if (direct) return direct;
    }

    // Try recovering a known tool name from title when `name` was absent or generic.
    if (title) {
      const fromTitle = extractToolNameFromTitle(title);
      if (fromTitle && fromTitle.toLowerCase() !== raw.toLowerCase()) {
        const viaTitle = classifyAcpTool(fromTitle, validAcpKind);
        if (viaTitle !== 'other') return viaTitle;
      }
    }

    // Fall back to the ACP protocol `kind` enum.
    if (validAcpKind && validAcpKind !== 'other') {
      return ACP_KIND_TO_UI[validAcpKind];
    }

    return 'other';
  }

  /**
   * Formats a raw tool identifier into Title Case words (`my_custom-tool` -> `My Custom Tool`).
   * @param {string} raw
   * @returns {string}
   */
  function humanizeToolName(raw) {
    const cleaned = String(raw || '').trim();
    if (!cleaned || /^(?:other|tool|unknown)$/i.test(cleaned)) return 'Tool';
    const spaced = cleaned
      .replace(/__/g, ' ')
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/[-_.:/]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!spaced) return 'Tool';
    return spaced
      .split(' ')
      .map((w) => (/^(?:mcp|lsp|git|url|uri|sql|aws|api|acp|cli|id|ui|dom|pdf|svg|png|json|xml|html|css|http|https)$/i.test(w)
        ? w.toUpperCase()
        : w.charAt(0).toUpperCase() + w.slice(1)))
      .join(' ');
  }

  /**
   * Produces a crisp human-readable badge label for a tool card.
   * @param {string | undefined} name
   * @param {UiToolKind | undefined} [uiKind]
   * @param {string | undefined} [acpKind]
   * @param {string | undefined} [title]
   * @returns {string}
   */
  function displayNameForAcpTool(name, uiKind, acpKind, title) {
    const raw = String(name || '').trim();
    const kind = uiKind || classifyAcpTool(raw, acpKind, title);
    const parsed = parseToolName(raw);
    const clean = compactName(parsed.base);

    // MCP tools always show `MCP · server · tool` (or `MCP · server`).
    if (parsed.isMcp) {
      if (parsed.mcpServer && parsed.mcpTool) return `MCP · ${parsed.mcpServer} · ${parsed.mcpTool}`;
      if (parsed.mcpServer) return `MCP · ${parsed.mcpServer}`;
      return 'MCP';
    }

    if (kind === 'plug') {
      if (parsed.namespace === 'extensionmanager') return 'Extensions';
      if (clean === 'toolsearch') return 'Tool Search';
      if (clean === 'useaws') return 'AWS';
      return 'MCP';
    }

    if (kind === 'skill') return 'Load Skill';
    if (kind === 'shell') return 'Run';
    if (kind === 'edit') return 'Edit';
    if (kind === 'delete') return 'Delete';
    if (kind === 'move') return 'Move';
    if (kind === 'read') return LIST_DISPLAY_RE.test(clean) ? 'List' : 'View';

    if (kind === 'search') {
      if (GREP_DISPLAY_RE.test(clean)) return 'Grep';
      if (GLOB_DISPLAY_RE.test(clean)) return 'Glob';
      return 'Search';
    }

    if (kind === 'web') {
      if (BROWSER_DISPLAY_RE.test(clean) || /^browser(?:[_:-]|__)/i.test(raw)) return 'Browser';
      if (WEB_SEARCH_DISPLAY_RE.test(clean)) return 'Web Search';
      return 'Web Fetch';
    }

    if (kind === 'image') {
      if (DIAGRAM_DISPLAY_RE.test(clean)) return 'Diagram';
      if (SCREENSHOT_DISPLAY_RE.test(clean)) return 'Screenshot';
      return 'Image';
    }

    if (kind === 'todo') {
      if (clean === 'updatesteps') return 'Update To-Dos';
      return 'Todo';
    }

    if (kind === 'plan') return 'Plan';
    if (kind === 'think') return 'Think';
    if (kind === 'mode') return 'Mode';
    if (kind === 'memory') return 'Memory';
    if (kind === 'question') return 'Question';

    if (kind === 'lsp') {
      return DIAGNOSTICS_DISPLAY_RE.test(clean) ? 'Diagnostics' : 'LSP';
    }

    if (kind === 'git') return 'Git';

    if (kind === 'agent') {
      if (clean === 'managesubagents') return 'ManageSubagents';
      if (clean === 'definesubagent') return 'DefineSubagent';
      if (clean === 'swarm') return 'Swarm';
      if (clean === 'runworkflow') return 'Workflow';
      return 'Subagent';
    }

    if (kind === 'task') {
      if (clean === 'managetask') return 'ManageTask';
      if (clean === 'batch') return 'Batch';
      return 'Task';
    }

    if (kind === 'handback') {
      if (clean === 'attemptcompletion') return 'Complete';
      return 'Handback';
    }

    if (kind === 'message') return 'Message';
    if (kind === 'schedule') return 'Schedule';
    if (kind === 'monitor') return 'Monitor';
    if (kind === 'stop') return 'Stop';
    if (kind === 'worktree') return 'Worktree';
    if (kind === 'remote') return 'Remote';

    return humanizeToolName(parsed.namespace ? `${parsed.namespace} ${parsed.base}` : raw);
  }

  /**
   * Pure-JS path relativizer (works in Node and browser, POSIX and Windows).
   * Returns `targetPath` unchanged when outside `cwd` or equal to `cwd`.
   * @param {string | undefined} targetPath
   * @param {string | undefined} cwd
   * @returns {string | undefined}
   */
  function relativizePath(targetPath, cwd) {
    if (typeof targetPath !== 'string' || !targetPath.trim()) return undefined;
    let raw = targetPath.trim();
    if (/^file:\/\//i.test(raw)) {
      try {
        raw = decodeURIComponent(raw.replace(/^file:\/\//i, ''));
        if (/^\/[A-Za-z]:\//.test(raw)) raw = raw.slice(1);
      } catch {
        // Keep raw if malformed URI encoding.
      }
    }
    if (typeof cwd !== 'string' || !cwd.trim()) return raw;

    /** @param {string} p */
    const norm = (p) => p.replace(/\\/g, '/').replace(/\/+$/, '');
    const cwdNorm = norm(cwd.trim());
    const tgtNorm = norm(raw);
    if (!cwdNorm) return raw;

    // Detect Windows drive-letter paths for case-insensitive root comparison.
    const isWin = /^[A-Za-z]:\//.test(cwdNorm) || /^[A-Za-z]:\//.test(tgtNorm);
    const cwdCmp = isWin ? cwdNorm.toLowerCase() : cwdNorm;
    const tgtCmp = isWin ? tgtNorm.toLowerCase() : tgtNorm;

    if (tgtCmp === cwdCmp) return raw;
    if (tgtCmp.startsWith(`${cwdCmp}/`)) {
      const rel = tgtNorm.slice(cwdNorm.length + 1);
      return rel || raw;
    }
    return raw;
  }

  /** @param {unknown} text */
  function splitDiffLines(text) {
    if (typeof text !== 'string' || text.length === 0) return [];
    const normalized = text.replace(/\r\n/g, '\n');
    const trimmed = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized;
    return trimmed.length === 0 ? [] : trimmed.split('\n');
  }

  /**
   * Formats `{ oldText, newText }` into a compact `-`/`+`/` ` diff string for Clanker's `viewDiff`.
   * @param {string | null | undefined} oldText
   * @param {string | null | undefined} newText
   * @returns {string}
   */
  function formatAcpDiff(oldText, newText) {
    const oldLines = splitDiffLines(oldText);
    const newLines = splitDiffLines(newText);
    if (!oldLines.length && !newLines.length) return '';

    let prefix = 0;
    const maxPrefix = Math.min(oldLines.length, newLines.length);
    while (prefix < maxPrefix && oldLines[prefix] === newLines[prefix]) prefix += 1;

    let suffix = 0;
    const maxSuffix = Math.min(oldLines.length - prefix, newLines.length - prefix);
    while (
      suffix < maxSuffix
      && oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
    ) {
      suffix += 1;
    }

    const out = [];
    const ctxBefore = Math.min(prefix, 2);
    for (let i = prefix - ctxBefore; i < prefix; i += 1) {
      out.push(` ${oldLines[i]}`);
    }
    for (let i = prefix; i < oldLines.length - suffix; i += 1) {
      out.push(`-${oldLines[i]}`);
    }
    for (let i = prefix; i < newLines.length - suffix; i += 1) {
      out.push(`+${newLines[i]}`);
    }
    const ctxAfter = Math.min(suffix, 2);
    const suffixStart = oldLines.length - suffix;
    for (let i = suffixStart; i < suffixStart + ctxAfter; i += 1) {
      out.push(` ${oldLines[i]}`);
    }
    return out.join('\n');
  }

  /**
   * Normalizes a unified diff, Codex `*** Begin Patch` block, or Cline `<<<<<<< SEARCH` block
   * into `-`/`+`/` ` diff lines suitable for Clanker's `viewDiff`.
   * @param {string} patchText
   * @returns {string}
   */
  function normalizePatchText(patchText) {
    const raw = String(patchText || '').replace(/\r\n/g, '\n').trim();
    if (!raw) return '';

    // Cline SEARCH/REPLACE block format:
    // <<<<<<< SEARCH\n...\n=======\n...\n>>>>>>> REPLACE
    if (raw.includes('<<<<<<< SEARCH') && raw.includes('=======') && raw.includes('>>>>>>> REPLACE')) {
      const diffs = [];
      const re = /<<<<<<< SEARCH\n([\s\S]*?)\n=======\n([\s\S]*?)\n>>>>>>> REPLACE/g;
      let m;
      while ((m = re.exec(raw))) {
        const formatted = formatAcpDiff(m[1], m[2]);
        if (formatted) diffs.push(formatted);
      }
      if (diffs.length) return diffs.join('\n');
    }

    const out = [];
    for (const line of raw.split('\n')) {
      if (
        line.startsWith('diff --git ')
        || line.startsWith('index ')
        || line.startsWith('--- ')
        || line.startsWith('+++ ')
        || line.startsWith('@@ ')
        || line.startsWith('*** Begin Patch')
        || line.startsWith('*** End Patch')
        || line.startsWith('*** Update File:')
        || line.startsWith('*** Add File:')
        || line.startsWith('*** Delete File:')
        || line.startsWith('*** Move to:')
        || line.startsWith('\\ No newline at end of file')
      ) {
        continue;
      }
      if (line.startsWith('+') || line.startsWith('-') || line.startsWith(' ')) {
        out.push(line);
      }
    }
    return out.join('\n');
  }

  /**
   * Extracts a pair of `(oldText, newText)` from an edit-like object if present.
   * @param {Record<string, unknown>} obj
   * @returns {string}
   */
  function diffFromEditPair(obj) {
    /** @type {ReadonlyArray<[string, string]>} */
    const pairs = [
      ['old_string', 'new_string'],
      ['oldString', 'newString'],
      ['old_str', 'new_str'],
      ['oldStr', 'newStr'],
      ['oldText', 'newText'],
      ['old_text', 'new_text'],
      ['search', 'replace'],
      ['target', 'replacement'],
      ['Target', 'Replacement'],
      ['TargetContent', 'ReplacementContent'],
      ['old', 'new'],
    ];
    for (const [oldKey, newKey] of pairs) {
      if (typeof obj[oldKey] === 'string' && typeof obj[newKey] === 'string') {
        return formatAcpDiff(obj[oldKey], obj[newKey]);
      }
    }
    return '';
  }

  /**
   * Synthesizes a compact `-`/`+` diff from `rawInput` when the agent did not send a `{ type: 'diff' }` block.
   * @param {Record<string, unknown> | null} rawInput
   * @param {UiToolKind} uiKind
   * @param {string} toolName
   * @returns {string}
   */
  function synthesizeDiffFromRawInput(rawInput, uiKind, toolName) {
    if (!rawInput) return '';

    const single = diffFromEditPair(rawInput);
    if (single) return single;

    if (rawInput.edit && typeof rawInput.edit === 'object' && !Array.isArray(rawInput.edit)) {
      const nested = diffFromEditPair(/** @type {Record<string, unknown>} */ (rawInput.edit));
      if (nested) return nested;
    }

    const listKeys = ['edits', 'ReplacementChunks', 'changes'];
    for (const key of listKeys) {
      const arr = rawInput[key];
      if (!Array.isArray(arr) || !arr.length) continue;
      const parts = [];
      for (const item of arr) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const part = diffFromEditPair(/** @type {Record<string, unknown>} */ (item));
        if (part) parts.push(part);
      }
      if (parts.length) return parts.join('\n');
    }

    for (const patchKey of ['patch', 'diff', 'patchText', 'patch_text']) {
      if (typeof rawInput[patchKey] === 'string' && rawInput[patchKey].trim()) {
        const normalized = normalizePatchText(rawInput[patchKey]);
        if (normalized) return normalized;
      }
    }

    // New file write/create: preview content as `+` additions (bounded to avoid huge memory spikes).
    const clean = compactName(parseToolName(toolName).base);
    const isCreateOrWrite = uiKind === 'edit' && (
      /^(?:write|writefile|writetofile|create|createfile|savefile|fswrite)$/.test(clean)
      || rawInput.command === 'create'
      || rawInput.command === 'write'
    );
    if (isCreateOrWrite) {
      for (const bodyKey of ['content', 'file_text', 'fileText', 'CodeContent', 'text']) {
        const body = rawInput[bodyKey];
        if (typeof body === 'string' && body.length > 0 && body.length <= 64000) {
          return formatAcpDiff('', body);
        }
      }
    }

    return '';
  }

  /**
   * Normalizes ACP `locations` entries (`{ path, line? }`).
   * @param {unknown} rawLocations
   * @returns {AcpLocation[] | undefined}
   */
  function normalizeLocations(rawLocations) {
    if (!Array.isArray(rawLocations) || rawLocations.length === 0) return undefined;
    /** @type {AcpLocation[]} */
    const out = [];
    for (const loc of rawLocations) {
      if (!loc || typeof loc !== 'object' || Array.isArray(loc)) continue;
      const rec = /** @type {Record<string, unknown>} */ (loc);
      if (typeof rec.path !== 'string' || !rec.path.trim()) continue;
      /** @type {AcpLocation} */
      const entry = { path: rec.path };
      if (typeof rec.line === 'number' && Number.isInteger(rec.line) && rec.line >= 1) {
        entry.line = rec.line;
      }
      out.push(entry);
    }
    return out.length > 0 ? out : undefined;
  }

  /**
   * Extracts text, diff, images, terminalIds, and diff-embedded paths from ACP `content` blocks.
   * Supports both wrapped `{ type: 'content', content: { ... } }` and direct `{ type: 'text'|'image'|... }` forms.
   * @param {unknown} contentBlocks
   */
  function extractContentBlocks(contentBlocks) {
    /** @type {string[]} */
    const texts = [];
    /** @type {string[]} */
    const diffs = [];
    /** @type {AcpImageBlock[]} */
    const images = [];
    /** @type {string[]} */
    const terminalIds = [];
    /** @type {string | undefined} */
    let diffPath;

    if (!Array.isArray(contentBlocks)) {
      return { output: '', diff: '', images, terminalIds, diffPath };
    }

    /** @param {Record<string, unknown>} inner */
    const handleInnerBlock = (inner) => {
      if (inner.type === 'text' && typeof inner.text === 'string') {
        texts.push(inner.text);
        return;
      }
      if (inner.type === 'image' && typeof inner.data === 'string' && inner.data) {
        const mime = typeof inner.mimeType === 'string' && inner.mimeType
          ? inner.mimeType
          : (typeof inner.mediaType === 'string' && inner.mediaType ? inner.mediaType : undefined);
        images.push(mime ? { data: inner.data, mime, mediaType: mime } : { data: inner.data });
        return;
      }
      if (inner.type === 'resource' && inner.resource && typeof inner.resource === 'object' && !Array.isArray(inner.resource)) {
        const res = /** @type {Record<string, unknown>} */ (inner.resource);
        if (typeof res.text === 'string' && res.text) {
          texts.push(res.text);
        } else if (
          typeof res.blob === 'string'
          && res.blob
          && typeof res.mimeType === 'string'
          && res.mimeType.startsWith('image/')
        ) {
          images.push({ data: res.blob, mime: res.mimeType, mediaType: res.mimeType });
        } else if (typeof res.uri === 'string' && res.uri) {
          texts.push(res.uri);
        }
        return;
      }
      if (inner.type === 'resource_link' && typeof inner.uri === 'string' && inner.uri) {
        const label = typeof inner.title === 'string' && inner.title.trim()
          ? inner.title.trim()
          : (typeof inner.name === 'string' && inner.name.trim() ? inner.name.trim() : '');
        texts.push(label && label !== inner.uri ? `${label} (${inner.uri})` : inner.uri);
      }
    };

    for (const rawBlock of contentBlocks) {
      if (!rawBlock || typeof rawBlock !== 'object' || Array.isArray(rawBlock)) continue;
      const block = /** @type {Record<string, unknown>} */ (rawBlock);

      if (block.type === 'content' && block.content && typeof block.content === 'object' && !Array.isArray(block.content)) {
        handleInnerBlock(/** @type {Record<string, unknown>} */ (block.content));
      } else if (block.type === 'diff' && typeof block.newText === 'string') {
        if (!diffPath && typeof block.path === 'string' && block.path.trim()) {
          diffPath = block.path.trim();
        }
        const formatted = formatAcpDiff(
          typeof block.oldText === 'string' ? block.oldText : '',
          block.newText,
        );
        if (formatted) diffs.push(formatted);
      } else if (block.type === 'terminal') {
        if (typeof block.terminalId === 'string' && block.terminalId && !terminalIds.includes(block.terminalId)) {
          terminalIds.push(block.terminalId);
        }
        if (typeof block.output === 'string' && block.output) {
          texts.push(block.output);
        } else if (typeof block.text === 'string' && block.text) {
          texts.push(block.text);
        }
      } else {
        handleInnerBlock(block);
      }
    }

    return {
      output: texts.join('\n'),
      diff: diffs.join('\n'),
      images,
      terminalIds,
      diffPath,
    };
  }

  /**
   * Formats `update.rawOutput` (strings, stdout/stderr objects, block arrays, or JSON objects)
   * into displayable text.
   * @param {unknown} rawOutput
   * @returns {string}
   */
  function extractRawOutputText(rawOutput) {
    if (rawOutput === null || rawOutput === undefined) return '';
    if (typeof rawOutput === 'string') return rawOutput;
    if (typeof rawOutput === 'number' || typeof rawOutput === 'boolean') return String(rawOutput);

    if (Array.isArray(rawOutput)) {
      if (rawOutput.every((x) => typeof x === 'string')) {
        return rawOutput.join('\n');
      }
      const extracted = extractContentBlocks(rawOutput);
      if (extracted.output) return extracted.output;
      try {
        return JSON.stringify(rawOutput, null, 2);
      } catch {
        return '';
      }
    }

    if (typeof rawOutput === 'object') {
      const obj = /** @type {Record<string, unknown>} */ (rawOutput);
      const hasStdout = typeof obj.stdout === 'string';
      const hasStderr = typeof obj.stderr === 'string';
      if (hasStdout || hasStderr) {
        const parts = [];
        if (hasStdout && /** @type {string} */ (obj.stdout).length > 0) parts.push(/** @type {string} */ (obj.stdout));
        if (hasStderr && /** @type {string} */ (obj.stderr).length > 0) parts.push(/** @type {string} */ (obj.stderr));
        if (parts.length) return parts.join('\n');
        const exitCode = typeof obj.exitCode === 'number'
          ? obj.exitCode
          : (typeof obj.exit_code === 'number' ? obj.exit_code : undefined);
        if (typeof exitCode === 'number' && exitCode !== 0) return `Exit code ${exitCode}`;
        return '';
      }

      if (Array.isArray(obj.content)) {
        const extracted = extractContentBlocks(obj.content);
        if (extracted.output) return extracted.output;
      }

      for (const key of ['output', 'text', 'content', 'result', 'message', 'error']) {
        if (typeof obj[key] === 'string' && obj[key]) return /** @type {string} */ (obj[key]);
      }

      try {
        const serialized = JSON.stringify(obj, null, 2);
        return serialized === '{}' ? '' : serialized;
      } catch {
        return '';
      }
    }

    return '';
  }

  /**
   * Merges `content` text and `rawOutput` text without duplicating identical payloads.
   * @param {string} contentText
   * @param {string} rawOutputText
   * @returns {string}
   */
  function mergeOutputText(contentText, rawOutputText) {
    const a = String(contentText || '');
    const b = String(rawOutputText || '');
    const aTrim = a.trim();
    const bTrim = b.trim();
    if (!aTrim) return b;
    if (!bTrim) return a;
    if (aTrim === bTrim || a.includes(bTrim)) return a;
    if (b.includes(aTrim)) return b;
    return `${a}\n${b}`;
  }

  /**
   * Normalizes `rawInput` into a plain object when possible (also parsing JSON strings).
   * @param {unknown} rawInput
   * @returns {{ obj: Record<string, unknown> | null, str: string | undefined }}
   */
  function parseRawInput(rawInput) {
    if (rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput)) {
      return { obj: /** @type {Record<string, unknown>} */ (rawInput), str: undefined };
    }
    if (typeof rawInput === 'string') {
      const trimmed = rawInput.trim();
      if (!trimmed) return { obj: null, str: undefined };
      if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
        try {
          const parsed = JSON.parse(trimmed);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return { obj: /** @type {Record<string, unknown>} */ (parsed), str: undefined };
          }
        } catch {
          // Fall back to raw string.
        }
      }
      return { obj: null, str: trimmed };
    }
    return { obj: null, str: undefined };
  }

  /**
   * Joins an argv array (`['npm', 'test', '--', 'a b']`) into a readable shell command string.
   * @param {unknown[]} argv
   * @returns {string}
   */
  function formatArgv(argv) {
    return argv
      .filter((x) => typeof x === 'string' && x.length > 0)
      .map((arg) => (/\s/.test(/** @type {string} */ (arg)) ? JSON.stringify(arg) : /** @type {string} */ (arg)))
      .join(' ');
  }

  /**
   * Picks the first non-empty string value from `obj` matching `keys`.
   * @param {Record<string, unknown> | null} obj
   * @param {readonly string[]} keys
   * @returns {string | undefined}
   */
  function pickString(obj, keys) {
    if (!obj) return undefined;
    for (const key of keys) {
      const val = obj[key];
      if (typeof val === 'string' && val.trim()) return val.trim();
    }
    return undefined;
  }

  /**
   * Picks a shell command (string or string[]) from `obj`.
   * @param {Record<string, unknown> | null} obj
   * @param {readonly string[]} keys
   * @returns {string | undefined}
   */
  function pickCommandLike(obj, keys) {
    if (!obj) return undefined;
    for (const key of keys) {
      const val = obj[key];
      if (typeof val === 'string' && val.trim()) return val.trim();
      if (Array.isArray(val) && val.length > 0) {
        const joined = formatArgv(val);
        if (joined) return joined;
      }
    }
    return undefined;
  }

  /**
   * Picks a first path from array keys like `paths: ['a.js', 'b.js']`.
   * @param {Record<string, unknown> | null} obj
   * @param {readonly string[]} keys
   * @returns {string[]}
   */
  function pickStringArray(obj, keys) {
    if (!obj) return [];
    for (const key of keys) {
      const val = obj[key];
      if (Array.isArray(val)) {
        const strings = val.filter((x) => typeof x === 'string' && x.trim()).map((x) => /** @type {string} */ (x).trim());
        if (strings.length) return strings;
      }
    }
    return [];
  }

  /**
   * Extracts a file path from Codex `apply_patch` headers (`*** Update File: path`) or unified diff headers.
   * @param {Record<string, unknown> | null} obj
   * @returns {string | undefined}
   */
  function pathFromPatchInput(obj) {
    if (!obj) return undefined;
    for (const key of ['patch', 'diff', 'patchText', 'patch_text']) {
      const text = obj[key];
      if (typeof text !== 'string' || !text) continue;
      const codex = /^\*\*\* (?:Update|Add|Delete) File:\s*(.+)$/m.exec(text);
      if (codex) return codex[1].trim();
      const unified = /^\+\+\+\s+(?:b\/)?([^\t\n]+)/m.exec(text);
      if (unified && unified[1].trim() !== '/dev/null') return unified[1].trim();
    }
    return undefined;
  }

  /**
   * Converts ACP `session/update` `plan` entries (`[{ content, priority, status }]`) or any agent's
   * todo/steps array into Clanker's native `update_steps` checklist structure and text (`✓` / `▸` / `○`).
   * @param {unknown} entries
   * @param {{ includePriority?: boolean }} [options]
   * @returns {FormattedPlanTodo}
   */
  function formatAcpPlanAsTodo(entries, options = {}) {
    const rawList = Array.isArray(entries) ? entries : [];
    const includePriority = Boolean(options && options.includePriority);
    /** @type {TodoStep[]} */
    const steps = [];

    for (const entry of rawList) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const rec = /** @type {Record<string, unknown>} */ (entry);
      const title = pickString(rec, ['content', 'title', 'step', 'text', 'task', 'description']) || '';
      if (!title) continue;

      let rawStatus = 'pending';
      if (typeof rec.completed === 'boolean') {
        rawStatus = rec.completed ? 'completed' : 'pending';
      } else if (typeof rec.done === 'boolean') {
        rawStatus = rec.done ? 'completed' : 'pending';
      } else if (typeof rec.status === 'string' && rec.status.trim()) {
        rawStatus = rec.status.trim().toLowerCase();
      } else if (typeof rec.state === 'string' && rec.state.trim()) {
        rawStatus = rec.state.trim().toLowerCase();
      }

      /** @type {'done' | 'in_progress' | 'pending'} */
      let status = 'pending';
      if (/^(?:complete|completed|done|finished|succeeded|passed)$/.test(rawStatus)) {
        status = 'done';
      } else if (/^(?:in.?progress|active|working|running|current)$/.test(rawStatus)) {
        status = 'in_progress';
      }

      const rawPriority = typeof rec.priority === 'string' ? rec.priority.trim().toLowerCase() : '';
      const priority = rawPriority === 'high' || rawPriority === 'medium' || rawPriority === 'low'
        ? /** @type {'high' | 'medium' | 'low'} */ (rawPriority)
        : undefined;

      steps.push(priority ? { title, status, rawStatus, priority } : { title, status, rawStatus });
    }

    let done = 0;
    let active = 0;
    let pending = 0;
    for (const step of steps) {
      if (step.status === 'done') done += 1;
      else if (step.status === 'in_progress') active += 1;
      else pending += 1;
    }

    const current = steps.find((s) => s.status === 'in_progress') || steps.find((s) => s.status !== 'done');
    const label = !steps.length
      ? ''
      : current
        ? `${current.title} (${steps.indexOf(current) + 1}/${steps.length})`
        : `All ${steps.length} to-dos done`;

    const text = steps
      .map((s) => {
        const mark = s.status === 'done' ? '✓' : s.status === 'in_progress' ? '▸' : '○';
        const suffix = includePriority && s.priority ? ` [${s.priority}]` : '';
        return `${mark} ${s.title}${suffix}`;
      })
      .join('\n');

    return {
      name: 'update_steps',
      uiKind: 'todo',
      displayName: 'Update To-Dos',
      label,
      text,
      steps,
      counts: { total: steps.length, done, active, pending },
    };
  }

  /**
   * Computes a concise `summary` string when `title` (or `rawInput.description`) adds distinct
   * human intent beyond `command`, `file`, `toolName`, and `displayName`.
   * @param {string | undefined} title
   * @param {Record<string, unknown> | null} rawInputObj
   * @param {string | undefined} command
   * @param {string | undefined} file
   * @param {string} toolName
   * @param {string} displayName
   * @returns {string | undefined}
   */
  function computeSummary(title, rawInputObj, command, file, toolName, displayName) {
    const candidates = [
      title,
      pickString(rawInputObj, ['description', 'summary', 'toolSummary', 'tool_summary', 'reason']),
    ];

    /** @param {string | undefined} s */
    const norm = (s) => String(s || '').trim().replace(/^["'`]|["'`]$/g, '').replace(/\s+/g, ' ').toLowerCase();
    const cmdNorm = norm(command);
    const fileNorm = norm(file);
    const nameNorm = norm(toolName);
    const dispNorm = norm(displayName);

    for (const candidate of candidates) {
      if (!candidate) continue;
      const trimmed = candidate.trim();
      if (!trimmed) continue;
      const cNorm = norm(trimmed);
      if (!cNorm) continue;
      if (cNorm === cmdNorm || cNorm === fileNorm || cNorm === nameNorm || cNorm === dispNorm) continue;

      // Skip boilerplate titles like `"Read src/app.js"`, `"read_file: src/app.js"`, `"Bash: npm test"`.
      const stripped = trimmed
        .replace(/^[A-Za-z][A-Za-z0-9_.:-]{0,63}\s*(?::\s*|\s+)/, '')
        .trim();
      const sNorm = norm(stripped);
      if (sNorm && (sNorm === cmdNorm || sNorm === fileNorm)) continue;

      return trimmed;
    }
    return undefined;
  }

  /**
   * Extracts rich structured tool metadata from ANY ACP `tool_call` or `tool_call_update` payload.
   * @param {Record<string, unknown> | null | undefined} update
   * @param {string} [cwd]
   * @returns {AcpToolDetails}
   */
  function extractAcpToolDetails(update, cwd) {
    const rec = update && typeof update === 'object' && !Array.isArray(update)
      ? /** @type {Record<string, unknown>} */ (update)
      : {};

    const acpKind = normalizeAcpKind(rec.kind);
    const title = typeof rec.title === 'string' && rec.title.trim() ? rec.title.trim() : undefined;
    const locations = normalizeLocations(rec.locations);
    const { obj: rawInputObj, str: rawInputStr } = parseRawInput(rec.rawInput);
    const extracted = extractContentBlocks(rec.content);

    // 1. Recover programmatic tool name across all ACP agent conventions.
    const meta = rec._meta && typeof rec._meta === 'object' && !Array.isArray(rec._meta)
      ? /** @type {Record<string, unknown>} */ (rec._meta)
      : null;
    const metaClaude = meta && meta.claudeCode && typeof meta.claudeCode === 'object' && !Array.isArray(meta.claudeCode)
      ? /** @type {Record<string, unknown>} */ (meta.claudeCode)
      : null;

    const toolName = (
      pickString(metaClaude, ['toolName', 'tool_name', 'name'])
      || pickString(meta, ['toolName', 'tool_name', 'name'])
      || (typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : undefined)
      || pickString(rawInputObj, ['tool_name', 'toolName'])
      || extractToolNameFromTitle(title)
      || acpKind
      || 'other'
    );

    const editorSubcommand = rawInputObj && typeof rawInputObj.command === 'string'
      ? rawInputObj.command.trim().toLowerCase()
      : '';
    const effectiveAcpKind = (!acpKind || acpKind === 'other')
      && MULTI_MODE_EDITOR_RE.test(compactName(parseToolName(toolName).base))
      && editorSubcommand === 'view'
      ? 'read'
      : acpKind;

    const uiKind = classifyAcpTool(toolName, effectiveAcpKind, title);
    const displayName = displayNameForAcpTool(toolName, uiKind, effectiveAcpKind, title);

    // 2. Resolve file path (relativized against cwd).
    const pathList = pickStringArray(rawInputObj, ['paths', 'files', 'file_paths', 'filePaths']);
    const moveOldRaw = pickString(rawInputObj, ['old_path', 'oldPath', 'source', 'source_path', 'src', 'from', 'from_path']);
    const moveNewRaw = pickString(rawInputObj, ['new_path', 'newPath', 'destination', 'dest', 'dest_path', 'to', 'to_path']);

    const rawFile = (
      (uiKind === 'move' ? (moveNewRaw || moveOldRaw) : undefined)
      || pickString(rawInputObj, [
        'path', 'file_path', 'filePath', 'filename', 'fileName',
        'target_file', 'targetFile', 'file', 'absolute_path', 'AbsolutePath',
        'TargetFile', 'Path', 'target', 'directory', 'dir', 'dir_path',
        'folder', 'search_path', 'SearchPath', 'SearchDirectory',
      ])
      || pathList[0]
      || (locations && locations[0] ? locations[0].path : undefined)
      || extracted.diffPath
      || pathFromPatchInput(rawInputObj)
    );
    const file = relativizePath(rawFile, cwd);

    // 3. Extract Todo/Checklist payload when present in rawInput.
    /** @type {FormattedPlanTodo | undefined} */
    let todo;
    if (uiKind === 'todo' && rawInputObj) {
      const todoArr = rawInputObj.todos || rawInputObj.steps || rawInputObj.entries || rawInputObj.items || rawInputObj.tasks;
      if (Array.isArray(todoArr) && todoArr.length > 0) {
        const formatted = formatAcpPlanAsTodo(todoArr);
        if (formatted.steps.length > 0) todo = formatted;
      }
    }

    // 4. Resolve primary `command` / target string tailored to the tool's UI kind.
    /** @type {string | undefined} */
    let command;
    if (uiKind === 'shell') {
      command = pickCommandLike(rawInputObj, ['command', 'cmd', 'commandLine', 'CommandLine', 'script', 'code', 'bash', 'shell_command'])
        || rawInputStr
        || file
        || title;
    } else if (uiKind === 'move') {
      const oldRel = relativizePath(moveOldRaw, cwd);
      const newRel = relativizePath(moveNewRaw, cwd);
      command = oldRel && newRel ? `${oldRel} → ${newRel}` : (file || title);
    } else if (uiKind === 'web') {
      command = pickString(rawInputObj, ['url', 'uri', 'Url', 'URI', 'href', 'link', 'query', 'search_query', 'searchQuery', 'q', 'Query'])
        || rawInputStr
        || title;
    } else if (uiKind === 'search') {
      const pat = pickString(rawInputObj, [
        'pattern', 'query', 'regex', 'search_query', 'searchQuery',
        'glob', 'include', 'information_request', 'symbol', 'term', 'Query', 'Pattern',
      ]);
      if (pat && file && pat !== file && (GREP_DISPLAY_RE.test(compactName(parseToolName(toolName).base)) || compactName(parseToolName(toolName).base) === 'searchfiles')) {
        command = `${pat} in ${file}`;
      } else if (pat) {
        command = pat;
      } else {
        command = file || rawInputStr || title;
      }
    } else if (uiKind === 'read' || uiKind === 'edit' || uiKind === 'delete') {
      if (pathList.length > 1) {
        const firstRel = relativizePath(pathList[0], cwd) || pathList[0];
        command = `${firstRel} (+${pathList.length - 1})`;
      } else {
        command = file || rawInputStr || title;
      }
    } else if (uiKind === 'todo') {
      command = (todo && todo.label)
        || pickString(rawInputObj, ['subject', 'title', 'task', 'content', 'action'])
        || title;
    } else if (uiKind === 'skill') {
      command = pickString(rawInputObj, ['skill', 'skill_name', 'skillName', 'name']) || file || title;
    } else if (uiKind === 'question') {
      const qArr = rawInputObj && Array.isArray(rawInputObj.questions) ? rawInputObj.questions : null;
      const firstQ = qArr && qArr[0] && typeof qArr[0] === 'object'
        ? pickString(/** @type {Record<string, unknown>} */ (qArr[0]), ['question', 'prompt', 'header', 'text'])
        : undefined;
      command = pickString(rawInputObj, ['question', 'prompt', 'message', 'text']) || firstQ || title;
    } else if (uiKind === 'mode') {
      command = pickString(rawInputObj, ['mode', 'mode_id', 'modeId', 'target_mode', 'name']) || title;
    } else if (uiKind === 'agent') {
      command = pickString(rawInputObj, ['description', 'role', 'subagent_type', 'agent', 'task', 'prompt']) || title;
    } else if (uiKind === 'git') {
      command = pickCommandLike(rawInputObj, ['command', 'subcommand', 'action', 'ref', 'branch', 'message']) || file || title;
    } else if (uiKind === 'lsp') {
      const sym = pickString(rawInputObj, ['symbol', 'query', 'operation', 'action', 'method']);
      command = sym && file ? `${sym} · ${file}` : (sym || file || title);
    } else {
      command = pickCommandLike(rawInputObj, ['command', 'cmd', 'commandLine', 'script', 'query', 'pattern', 'regex', 'url', 'uri'])
        || file
        || rawInputStr
        || title;
    }

    // 5. Diff: explicit ACP `{ type: 'diff' }` blocks win; otherwise synthesize from `rawInput`.
    const diff = extracted.diff || synthesizeDiffFromRawInput(rawInputObj, uiKind, toolName);

    // 6. Output: combine ACP content text + rawOutput (without duplication); fall back to todo checklist.
    const rawOutText = extractRawOutputText(rec.rawOutput);
    let output = mergeOutputText(extracted.output, rawOutText);
    if (!output && todo && todo.text) {
      output = todo.text;
    }

    // 7. Summary: concise human title/description when distinct from command & file.
    const summary = computeSummary(title, rawInputObj, command, file, toolName, displayName);

    return {
      toolName,
      acpKind,
      uiKind,
      displayName,
      command,
      file,
      summary,
      output,
      diff,
      images: extracted.images,
      terminalIds: extracted.terminalIds,
      locations,
      ...(todo ? { todo } : {}),
    };
  }

  const api = Object.freeze({
    ACP_TOOL_KINDS,
    UI_TOOL_KINDS,
    classifyAcpTool,
    displayNameForAcpTool,
    extractAcpToolDetails,
    formatAcpPlanAsTodo,
    formatAcpDiff,
    relativizePath,
  });

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  const g = /** @type {Record<string, unknown>} */ (typeof globalThis !== 'undefined' ? globalThis : {});
  if (typeof g.window === 'object' && g.window !== null) {
    /** @type {Record<string, unknown>} */ (g.window).ClankerAcpTools = api;
  }
})();
