import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

export type InjectionCadence = 'every-turn' | 'turn-1' | 'every-8-turns' | 'conditional';

export interface AgentPromptInjection {
  readonly id: string;
  readonly name: string;
  readonly cadence: InjectionCadence;
  readonly cadenceLabel: string;
  readonly source: string;
  readonly lines: number;
  readonly chars: number;
  readonly tokens: number;
  readonly text: string;
  readonly compactionNote: string;
  readonly targetTokens: number;
}

export interface AgentMcpTool {
  readonly name: string;
  readonly title: string;
  readonly source: string;
  readonly schemaChars: number;
  readonly schemaTokens: number;
  readonly descChars: number;
  readonly descTokens: number;
  readonly conditionalOpportunity: string;
  readonly targetTokens: number;
  readonly schemaJson: string;
}

export interface AgentSkillEntry {
  readonly id: string;
  readonly name: string;
  readonly kind: 'bundled' | 'bundled-companion' | 'module' | 'module-companion';
  readonly file: string;
  readonly totalLines: number;
  readonly frontmatterLines: number;
  readonly bodyLines: number;
  readonly chars: number;
  readonly tokens: number;
  readonly frontmatterDescChars: number;
  readonly frontmatterIndexChars: number;
  readonly frontmatterIndexTokens: number;
  readonly description: string;
  readonly text: string;
  readonly targetBodyLines: number;
  readonly targetFrontmatterTokens: number;
  readonly compactionNote: string;
}

export interface CompactionAction {
  readonly id: string;
  readonly title: string;
  readonly layer: 'prompt' | 'mcp' | 'skills';
  readonly currentPerTurnTokens: number;
  readonly targetPerTurnTokens: number;
  readonly savings20Turns: number;
  readonly files: readonly string[];
  readonly rationale: string;
}

export interface AgentContextInventory {
  readonly generatedAt: string;
  readonly benchmarkNote: string;
  readonly promptInjections: readonly AgentPromptInjection[];
  readonly mcpTools: readonly AgentMcpTool[];
  readonly skills: readonly AgentSkillEntry[];
  readonly compactionPlan: readonly CompactionAction[];
  readonly summary: {
    readonly everyTurnPromptChars: number;
    readonly everyTurnPromptTokens: number;
    readonly turn1ExtraPromptChars: number;
    readonly turn1ExtraPromptTokens: number;
    readonly periodic8PromptChars: number;
    readonly periodic8PromptTokens: number;
    readonly mcpTotalChars: number;
    readonly mcpTotalTokens: number;
    readonly mcpToolCount: number;
    readonly skillIndexChars: number;
    readonly skillIndexTokens: number;
    readonly skillFileCount: number;
    readonly skillEntryCount: number;
    readonly skillTotalLines: number;
    readonly skillTotalChars: number;
    readonly skillTotalTokens: number;
    readonly turn1TotalChars: number;
    readonly turn1TotalTokens: number;
    readonly resumedTurnTotalChars: number;
    readonly resumedTurnTotalTokens: number;
    readonly session20TurnsTokens: number;
    readonly targetResumedTurnTokens: number;
    readonly targetTurn1Tokens: number;
    readonly targetSession20TurnsTokens: number;
  };
}

const approxTokens = (text: string): number => {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return Math.max(1, Math.ceil(trimmed.length / 4));
};

const countLines = (text: string): number => (text ? text.split(/\r?\n/).length : 0);

function parseSkillFrontmatter(raw: string): {
  name: string;
  description: string;
  frontmatterLines: number;
  bodyLines: number;
} {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) {
    return { name: '', description: '', frontmatterLines: 0, bodyLines: countLines(raw) };
  }
  const fm = match[1];
  const name = fm.match(/^name:\s*(.+)$/m)?.[1]?.trim().replace(/^['"]|['"]$/g, '') || '';
  const description = fm.match(/^description:\s*(.+)$/m)?.[1]?.trim().replace(/^['"]|['"]$/g, '') || '';
  const frontmatterLines = match[0].trimEnd().split(/\r?\n/).length;
  const body = raw.slice(match[0].length);
  const bodyLines = body.trim() ? body.trimEnd().split(/\r?\n/).length : 0;
  return { name, description, frontmatterLines, bodyLines };
}

function readOptionalModules(root: string): Array<{ id: string; title: string; status: string; useWhen: string; commands: Record<string, string> }> {
  const modulesDir = path.join(root, 'modules');
  if (!fs.existsSync(modulesDir)) return [];
  const out: Array<{ id: string; title: string; status: string; useWhen: string; commands: Record<string, string> }> = [];
  for (const entry of fs.readdirSync(modulesDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    const manifestPath = path.join(modulesDir, entry.name, 'plugin.json');
    if (!fs.existsSync(manifestPath)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const c = parsed?.clanker;
      if (c?.id) {
        out.push({
          id: String(c.id),
          title: String(c.title || c.id),
          status: 'available',
          useWhen: String(c.useWhen || ''),
          commands: (c.commands && typeof c.commands === 'object' ? c.commands : {}) as Record<string, string>,
        });
      }
    } catch { /* ignore unreadable module manifest */ }
  }
  return out;
}

const SKILL_COMPACTION_NOTES: Record<string, { targetBodyLines: number; targetFmTok: number; note: string }> = {
  'extensions/chat/skills/clanker-ui-blocks/SKILL.md': {
    targetBodyLines: 28,
    targetFmTok: 28,
    note: 'Split 402-line full reference into a ~25-line trigger/routing index + on-demand schemas.md; cut 485-char frontmatter to ~110 chars.',
  },
  'extensions/chat/skills/clanker-controller/SKILL.md': {
    targetBodyLines: 22,
    targetFmTok: 26,
    note: 'Trim duplicate preview flags & secure-transfer prose that already live in CLI --help and tool docs; tighten 317-char frontmatter.',
  },
  'extensions/chat/skills/clanker-controller/gcode.md': {
    targetBodyLines: 22,
    targetFmTok: 0,
    note: 'Loaded on demand only; keep concise command examples and drop narrative prose.',
  },
  'extensions/chat/skills/clanker-controller/motion.md': {
    targetBodyLines: 24,
    targetFmTok: 0,
    note: 'Loaded on demand only; trim prose around JSON schema keys.',
  },
  'extensions/chat/skills/clanker-controller/design-controls.md': {
    targetBodyLines: 18,
    targetFmTok: 0,
    note: 'Loaded on demand only; already concise.',
  },
  'extensions/chat/skills/clanker-controller/modules.md': {
    targetBodyLines: 10,
    targetFmTok: 0,
    note: 'Already ultra-compact (12 lines).',
  },
  'extensions/chat/skills/clanker-load-agent/SKILL.md': {
    targetBodyLines: 10,
    targetFmTok: 24,
    note: 'Already very lean (14 lines); tighten frontmatter slightly.',
  },
  'extensions/chat/skills/clanker-orchestrate/SKILL.md': {
    targetBodyLines: 26,
    targetFmTok: 24,
    note: 'Deduplicate flags covered by clanker_routine_start MCP schema and clanker-ctl --help.',
  },
  'extensions/chat/skills/council/SKILL.md': {
    targetBodyLines: 16,
    targetFmTok: 24,
    note: 'Compress multi-sentence rules into crisp numbered steps (~15 lines).',
  },
  'modules/simulation/skills/clanker-simulation/SKILL.md': {
    targetBodyLines: 24,
    targetFmTok: 26,
    note: 'Only linked when Simulation module is enabled; shorten 309-char frontmatter to ~100 chars.',
  },
  'modules/simulation/skills/clanker-simulation/fea-studies.md': {
    targetBodyLines: 45,
    targetFmTok: 0,
    note: 'Loaded on demand only; condense repetitive worked examples.',
  },
  'modules/colab/skills/clanker-colab/SKILL.md': {
    targetBodyLines: 28,
    targetFmTok: 26,
    note: 'Only linked when Colab module is enabled; tighten 280-char frontmatter to ~100 chars and let `clanker-preview colab --help` hold full flag lists.',
  },
  'modules/drawings/skills/clanker-drawings/SKILL.md': {
    targetBodyLines: 30,
    targetFmTok: 26,
    note: 'Only linked when Drawings module is enabled; move flag table into --help and trim 269-char frontmatter.',
  },
};

const MCP_COMPACTION_NOTES: Record<string, { targetTokens: number; note: string }> = {
  clanker_present: {
    targetTokens: 110,
    note: 'Remove inline per-kind schema list (614c description) because validation already returns the exact field hint on error, or omit when visual blocks are disabled.',
  },
  react: {
    targetTokens: 70,
    note: 'Trim 400-char emoji examples to 1 crisp sentence; already gated by aiChatPanel.promptReactions.',
  },
  clanker_inspect: {
    targetTokens: 210,
    note: 'Shorten 532-char description to compact target list; keep enum self-explanatory.',
  },
  clanker_open: {
    targetTokens: 110,
    note: 'Tighten description from 264 chars to ~90 chars.',
  },
  clanker_message: {
    targetTokens: 0,
    note: 'Attach only when People contacts or paired Dots exist (0 tokens in solo chats); tighten description.',
  },
  clanker_routine_start: {
    targetTokens: 220,
    note: 'Condense nested lane property descriptions; optionally attach only in multi-file git repos.',
  },
  clanker_routine_control: {
    targetTokens: 0,
    note: 'Attach only while a routine run is active (0 tokens in normal chats).',
  },
  clanker_worktree_create: {
    targetTokens: 85,
    note: 'Attach only in git repositories; keep 1-line description.',
  },
  clanker_module_install: {
    targetTokens: 0,
    note: 'Attach only when at least one unblocked optional module is available to install (0 tokens when all installed or blocked).',
  },
  clanker_vscode_command: {
    targetTokens: 0,
    note: 'Attach only when aiChatPanel.allowedVscodeCommands is non-empty (0 tokens by default!).',
  },
  clanker_3d_build: {
    targetTokens: 0,
    note: 'Attach only when a CAD/3D session or Downloads watcher is active (0 tokens in non-3D chats).',
  },
};

export function buildAgentContextInventory(root: string): AgentContextInventory {
  const promptInjectionsMod = require(path.join(root, 'extensions', 'chat', 'lib', 'prompt-injections.ts')) as {
    readPromptInjectionsSnapshot: (args: Record<string, unknown>) => any;
  };
  const clankerOpsMod = require(path.join(root, 'extensions', 'chat', 'lib', 'clanker-ops.ts')) as {
    toolsFor: (opts: { control?: boolean; ui?: boolean; react?: boolean }) => Array<Record<string, any>>;
  };
  const reactionMcpMod = require(path.join(root, 'extensions', 'chat', 'lib', 'reaction-mcp.ts')) as {
    PRESENT_TOOL?: Record<string, any>;
    TOOL?: Record<string, any>;
  };

  const skillPath = path.join(root, 'extensions', 'chat', 'skills', 'clanker-controller', 'SKILL.md');
  const defaultSettingsHint =
    'Clanker settings: ~/.config/Code/User/globalStorage/clanker-controller-data/session/clanker-settings.json holds Clanker Controller\'s settings as JSON ("aiChatPanel.*" keys; allowed values in ~/.config/Code/User/globalStorage/clanker-controller-data/session/clanker-settings.schema.json). When a user reports a problem that one of these settings fixes, edit the value there: it applies at once, no reload. A null value resets a key. permissionMode, verifyCommand, and allowedVscodeCommands can only be changed by the user.';
  const defaultPreviewHint =
    'Clanker 2D/3D preview: run `"~/.clanker/clanker-preview" render|sheet|animate|inspect|validate <file>` (or `node "~/.clanker/clanker-preview.js" ...`) to screenshot or validate 3D CAD (STL/STEP/IGES/3MF/OBJ/GLB/PLY/SPLAT), game and film scenes (Godot .tscn, Unity .unity/.prefab, FBX, USD, .blend) and 2D drawings/PCBs (DXF/DWG/Gerber/Excellon/SVG). --mode studio|clay|xray|wireframe|hairline|cartoon|pbr|matcap, --check thickness|draft|clearance|overhang, --compare <old file>, --view, --section, --explode, --crop-to-content, --out; `animate --out x.mp4` films a clip or turntable; `--help` lists every flag.';

  const modules = readOptionalModules(root);
  const snap = promptInjectionsMod.readPromptInjectionsSnapshot({
    get: (_key: string, fallback: unknown) => fallback,
    skillPath,
    modules,
    defaultSettingsHint,
    defaultPreviewHint,
  });

  const makeInjection = (
    id: string,
    name: string,
    cadence: InjectionCadence,
    cadenceLabel: string,
    source: string,
    text: string,
    targetTokens: number,
    compactionNote: string,
  ): AgentPromptInjection => ({
    id,
    name,
    cadence,
    cadenceLabel,
    source,
    lines: countLines(text),
    chars: text.length,
    tokens: approxTokens(text),
    text,
    targetTokens,
    compactionNote,
  });

  const promptInjections: AgentPromptInjection[] = [
    makeInjection(
      'systemPrompt',
      'Default system prompt',
      'every-turn',
      'Every turn',
      'extensions/chat/webview-src/scripts/model-prompts.ts',
      snap.items.systemPrompt.defaultText,
      35,
      'Keep concise 1-sentence visual screenshot & file-path rule (~140 chars).',
    ),
    makeInjection(
      'visualReplyCue',
      'Visual reply cue (clanker-ui)',
      'every-turn',
      'Every turn',
      'extensions/chat/lib/scaffolding-rules.json',
      snap.visualCueDefault,
      30,
      'Replace 488-char checklist with the 24-token pointerText already defined in scaffolding-rules.json.',
    ),
    makeInjection(
      'settingsHint',
      'Clanker settings JSON hint',
      'every-turn',
      'Every turn',
      'extensions/chat/extension.ts',
      snap.items.settingsHint.defaultText,
      0,
      'Move out of every-turn system prompt into turn-1 capabilitiesHint or clanker-controller/SKILL.md (0 tok on resumed turns).',
    ),
    makeInjection(
      'previewHint',
      'Clanker 2D/3D preview CLI hint',
      'every-turn',
      'Every turn',
      'extensions/chat/extension.ts',
      snap.items.previewHint.defaultText,
      0,
      'Duplicates capabilitiesHint + clanker-controller/SKILL.md + --help; drop from every-turn prompt (saves 153 tok/turn).',
    ),
    makeInjection(
      'capabilitiesHint',
      'Capabilities index note',
      'turn-1',
      'Turn 1 only',
      'extensions/chat/lib/capabilities-hint.ts',
      snap.capabilitiesDefault,
      110,
      'Keep as a single compact turn-1 index (~440 chars) pointing to clanker-controller/SKILL.md and on-demand modules.',
    ),
    makeInjection(
      'visualShapesHint',
      'Inline clanker-ui JSON shapes (11 types)',
      'every-8-turns',
      'Turn 1 + every 8th turn',
      'extensions/chat/lib/capabilities-hint.ts',
      snap.visualShapesDefault,
      0,
      'Duplicates clanker_present MCP tool and clanker-ui-blocks/SKILL.md; drop periodic re-injection and let clanker_present return schema hints on demand.',
    ),
    makeInjection(
      'reactionsContext',
      'User emoji reaction guidance',
      'conditional',
      'Conditional (when reacted)',
      'extensions/chat/lib/prompt-injections.ts',
      snap.items.reactions.defaultText,
      28,
      'Only sent when the user reacted to a message; already lightweight.',
    ),
  ];

  // MCP tools exposed by local `clanker` stdio server
  const rawTools: Array<{ tool: Record<string, any>; source: string }> = [];
  if (reactionMcpMod.PRESENT_TOOL) {
    rawTools.push({ tool: reactionMcpMod.PRESENT_TOOL, source: 'extensions/chat/lib/reaction-mcp.ts' });
  }
  if (reactionMcpMod.TOOL) {
    rawTools.push({ tool: reactionMcpMod.TOOL, source: 'extensions/chat/lib/reaction-mcp.ts' });
  }
  for (const tool of clankerOpsMod.toolsFor({ control: true, ui: true, react: true })) {
    const clean = {
      name: tool.name,
      title: tool.title,
      description: tool.description,
      inputSchema: tool.inputSchema,
      annotations: tool.annotations,
    };
    rawTools.push({ tool: clean, source: 'extensions/chat/lib/clanker-ops.ts' });
  }

  const mcpTools: AgentMcpTool[] = rawTools.map(({ tool, source }) => {
    const schemaJson = JSON.stringify(tool, null, 2);
    const compactJson = JSON.stringify(tool);
    const desc = String(tool.description || '');
    const hint = MCP_COMPACTION_NOTES[tool.name] || {
      targetTokens: Math.ceil(approxTokens(compactJson) * 0.55),
      note: 'Trim verbose parameter descriptions.',
    };
    return {
      name: String(tool.name),
      title: String(tool.title || tool.name),
      source,
      schemaChars: compactJson.length,
      schemaTokens: approxTokens(compactJson),
      descChars: desc.length,
      descTokens: approxTokens(desc),
      conditionalOpportunity: hint.note,
      targetTokens: hint.targetTokens,
      schemaJson,
    };
  });

  // Bundled & optional module skills
  const discoverMdFiles = (baseDir: string, kind: 'bundled' | 'module'): Array<{ abs: string; rel: string; kind: AgentSkillEntry['kind'] }> => {
    if (!fs.existsSync(baseDir)) return [];
    const results: Array<{ abs: string; rel: string; kind: AgentSkillEntry['kind'] }> = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(abs);
        } else if (entry.isFile() && entry.name.endsWith('.md')) {
          const rel = path.relative(root, abs).split(path.sep).join('/');
          const isMain = entry.name === 'SKILL.md';
          const entryKind: AgentSkillEntry['kind'] =
            kind === 'bundled'
              ? isMain ? 'bundled' : 'bundled-companion'
              : isMain ? 'module' : 'module-companion';
          results.push({ abs, rel, kind: entryKind });
        }
      }
    };
    walk(baseDir);
    return results;
  };

  const skillDiscovered = [
    ...discoverMdFiles(path.join(root, 'extensions', 'chat', 'skills'), 'bundled'),
    ...modules.flatMap((m) => discoverMdFiles(path.join(root, 'modules', m.id, 'skills'), 'module')),
  ];

  const skills: AgentSkillEntry[] = skillDiscovered.map(({ abs, rel, kind }) => {
    const text = fs.readFileSync(abs, 'utf8');
    const fm = parseSkillFrontmatter(text);
    const isMain = path.basename(rel) === 'SKILL.md';
    const dirName = path.basename(path.dirname(rel));
    const displayName = fm.name || (isMain ? dirName : `${dirName}/${path.basename(rel)}`);
    const fmIndexChars = isMain ? displayName.length + fm.description.length + 12 : 0;
    const plan = SKILL_COMPACTION_NOTES[rel] || {
      targetBodyLines: Math.min(25, fm.bodyLines),
      targetFmTok: isMain ? 25 : 0,
      note: 'Review for compact instruction density.',
    };
    return {
      id: rel.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase(),
      name: displayName,
      kind,
      file: rel,
      totalLines: countLines(text),
      frontmatterLines: fm.frontmatterLines,
      bodyLines: fm.bodyLines,
      chars: text.length,
      tokens: approxTokens(text),
      frontmatterDescChars: fm.description.length,
      frontmatterIndexChars: fmIndexChars,
      frontmatterIndexTokens: fmIndexChars ? approxTokens('x'.repeat(fmIndexChars)) : 0,
      description: fm.description,
      text,
      targetBodyLines: plan.targetBodyLines,
      targetFrontmatterTokens: plan.targetFmTok,
      compactionNote: plan.note,
    };
  });

  const everyTurnPrompts = promptInjections.filter((p) => p.cadence === 'every-turn');
  const turn1Prompts = promptInjections.filter((p) => p.cadence === 'turn-1');
  const periodic8Prompts = promptInjections.filter((p) => p.cadence === 'every-8-turns');

  const everyTurnPromptChars = everyTurnPrompts.reduce((s, p) => s + p.chars, 0);
  const everyTurnPromptTokens = everyTurnPrompts.reduce((s, p) => s + p.tokens, 0);
  const turn1ExtraPromptChars =
    turn1Prompts.reduce((s, p) => s + p.chars, 0) + periodic8Prompts.reduce((s, p) => s + p.chars, 0);
  const turn1ExtraPromptTokens =
    turn1Prompts.reduce((s, p) => s + p.tokens, 0) + periodic8Prompts.reduce((s, p) => s + p.tokens, 0);
  const periodic8PromptChars = periodic8Prompts.reduce((s, p) => s + p.chars, 0);
  const periodic8PromptTokens = periodic8Prompts.reduce((s, p) => s + p.tokens, 0);

  const mcpTotalChars = mcpTools.reduce((s, t) => s + t.schemaChars, 0);
  const mcpTotalTokens = mcpTools.reduce((s, t) => s + t.schemaTokens, 0);

  const skillIndexChars = skills.reduce((s, sk) => s + sk.frontmatterIndexChars, 0);
  const skillIndexTokens = skills.reduce((s, sk) => s + sk.frontmatterIndexTokens, 0);
  const skillTotalLines = skills.reduce((s, sk) => s + sk.totalLines, 0);
  const skillTotalChars = skills.reduce((s, sk) => s + sk.chars, 0);
  const skillTotalTokens = skills.reduce((s, sk) => s + sk.tokens, 0);
  const skillEntryCount = skills.filter((sk) => sk.kind === 'bundled' || sk.kind === 'module').length;

  const resumedTurnTotalChars = everyTurnPromptChars + mcpTotalChars + skillIndexChars;
  const resumedTurnTotalTokens = everyTurnPromptTokens + mcpTotalTokens + skillIndexTokens;
  const turn1TotalChars = resumedTurnTotalChars + turn1ExtraPromptChars;
  const turn1TotalTokens = resumedTurnTotalTokens + turn1ExtraPromptTokens;
  // 20-turn session: Turn 1 + 19 resumed turns + 2 periodic re-injections (turns 8 & 16)
  const session20TurnsTokens = turn1TotalTokens + 19 * resumedTurnTotalTokens + 2 * periodic8PromptTokens;

  const targetEveryTurnPromptTokens = everyTurnPrompts.reduce((s, p) => s + p.targetTokens, 0);
  const targetTurn1ExtraTokens = turn1Prompts.reduce((s, p) => s + p.targetTokens, 0);
  const targetMcpTokens = mcpTools.reduce((s, t) => s + t.targetTokens, 0);
  const targetSkillIndexTokens = skills.reduce((s, sk) => s + sk.targetFrontmatterTokens, 0);

  const targetResumedTurnTokens = targetEveryTurnPromptTokens + targetMcpTokens + targetSkillIndexTokens;
  const targetTurn1Tokens = targetResumedTurnTokens + targetTurn1ExtraTokens;
  const targetSession20TurnsTokens = targetTurn1Tokens + 19 * targetResumedTurnTokens;

  const compactionPlan: CompactionAction[] = [
    {
      id: 'mcp-gating-and-trim',
      title: 'Gate unused MCP tools & trim verbose schemas',
      layer: 'mcp',
      currentPerTurnTokens: mcpTotalTokens,
      targetPerTurnTokens: targetMcpTokens,
      savings20Turns: (mcpTotalTokens - targetMcpTokens) * 20,
      files: ['extensions/chat/lib/clanker-ops.ts', 'extensions/chat/lib/reaction-mcp.ts'],
      rationale:
        'MCP schemas are the largest per-turn cost (~2,733 tok/turn). Omit vscode_command when allowlist is empty, message when no People/Dots exist, routine_control when no run is active, and module_install when no modules are installable; shorten remaining tool descriptions.',
    },
    {
      id: 'drop-every-turn-hints',
      title: 'Stop repeating preview & settings hints every turn',
      layer: 'prompt',
      currentPerTurnTokens:
        (promptInjections.find((p) => p.id === 'previewHint')?.tokens || 0) +
        (promptInjections.find((p) => p.id === 'settingsHint')?.tokens || 0),
      targetPerTurnTokens: 0,
      savings20Turns:
        ((promptInjections.find((p) => p.id === 'previewHint')?.tokens || 0) +
          (promptInjections.find((p) => p.id === 'settingsHint')?.tokens || 0)) *
        20,
      files: ['extensions/chat/extension.ts', 'extensions/chat/lib/prompt-injections.ts'],
      rationale:
        'previewHint (153 tok) and settingsHint (131 tok) repeat on every turn even in pure code/writing chats. Move both to a 1-line turn-1 pointer in capabilitiesHint and full flags inside clanker-controller/SKILL.md + --help.',
    },
    {
      id: 'compact-visual-cue-and-shapes',
      title: 'Use pointer-only visual cue & drop 11-shape re-injections',
      layer: 'prompt',
      currentPerTurnTokens:
        (promptInjections.find((p) => p.id === 'visualReplyCue')?.tokens || 0) +
        Math.round((periodic8PromptTokens * 3) / 20),
      targetPerTurnTokens: 30,
      savings20Turns:
        ((promptInjections.find((p) => p.id === 'visualReplyCue')?.tokens || 0) - 30) * 20 + periodic8PromptTokens * 3,
      files: ['extensions/chat/lib/scaffolding-rules.json', 'extensions/chat/lib/capabilities-hint.ts'],
      rationale:
        'scaffolding-rules.json already defines a 24-token pointerText. Dropping the 1,400-char visualShapesHint (turn 1 + every 8th turn) removes 3× duplication with clanker_present and clanker-ui-blocks/SKILL.md.',
    },
    {
      id: 'shorten-skill-frontmatter',
      title: 'Shorten SKILL.md frontmatter descriptions to ~100 chars',
      layer: 'skills',
      currentPerTurnTokens: skillIndexTokens,
      targetPerTurnTokens: targetSkillIndexTokens,
      savings20Turns: (skillIndexTokens - targetSkillIndexTokens) * 20,
      files: [
        'extensions/chat/skills/clanker-ui-blocks/SKILL.md',
        'extensions/chat/skills/clanker-controller/SKILL.md',
        'modules/simulation/skills/clanker-simulation/SKILL.md',
        'modules/drawings/skills/clanker-drawings/SKILL.md',
      ],
      rationale:
        'Agent CLIs include every linked skill name + description in the system prompt on every turn. Cutting long 270–485 char descriptions to ~90–110 chars trims recurring overhead without losing trigger accuracy.',
    },
    {
      id: 'split-ui-blocks-skill',
      title: 'Split 402-line clanker-ui-blocks/SKILL.md into ~25-line index + schemas.md',
      layer: 'skills',
      currentPerTurnTokens: 0,
      targetPerTurnTokens: 0,
      savings20Turns: 3600,
      files: ['extensions/chat/skills/clanker-ui-blocks/SKILL.md'],
      rationale:
        'Single largest on-demand skill (402 lines / ~4,588 tok — 19× longer than Google’s 21-line Deep Research skill). Keep a tiny trigger + block-choice table in SKILL.md and load per-type JSON examples only when needed.',
    },
  ];

  return {
    generatedAt: new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC',
    benchmarkNote:
      'Reference benchmark: Google’s Deep Research skill is 21 lines total (~10 agent-facing instruction lines). Token counts use the standard ~4 chars/token approximation matching extensions/chat/lib/prompt-injections.ts.',
    promptInjections,
    mcpTools,
    skills,
    compactionPlan,
    summary: {
      everyTurnPromptChars,
      everyTurnPromptTokens,
      turn1ExtraPromptChars,
      turn1ExtraPromptTokens,
      periodic8PromptChars,
      periodic8PromptTokens,
      mcpTotalChars,
      mcpTotalTokens,
      mcpToolCount: mcpTools.length,
      skillIndexChars,
      skillIndexTokens,
      skillFileCount: skills.length,
      skillEntryCount,
      skillTotalLines,
      skillTotalChars,
      skillTotalTokens,
      turn1TotalChars,
      turn1TotalTokens,
      resumedTurnTotalChars,
      resumedTurnTotalTokens,
      session20TurnsTokens,
      targetResumedTurnTokens,
      targetTurn1Tokens,
      targetSession20TurnsTokens,
    },
  };
}

if (import.meta.main) {
  const root = path.resolve(import.meta.dirname, '..');
  const inv = buildAgentContextInventory(root);
  console.log(JSON.stringify(inv.summary, null, 2));
}
