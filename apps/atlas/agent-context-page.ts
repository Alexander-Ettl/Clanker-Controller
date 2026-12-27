interface AgentPromptInjection {
  id: string;
  name: string;
  cadence: 'every-turn' | 'turn-1' | 'every-8-turns' | 'conditional';
  cadenceLabel: string;
  source: string;
  lines: number;
  chars: number;
  tokens: number;
  text: string;
  compactionNote: string;
  targetTokens: number;
}

interface AgentMcpTool {
  name: string;
  title: string;
  source: string;
  schemaChars: number;
  schemaTokens: number;
  descChars: number;
  descTokens: number;
  conditionalOpportunity: string;
  targetTokens: number;
  schemaJson: string;
}

interface AgentSkillEntry {
  id: string;
  name: string;
  kind: 'bundled' | 'bundled-companion' | 'module' | 'module-companion';
  file: string;
  totalLines: number;
  frontmatterLines: number;
  bodyLines: number;
  chars: number;
  tokens: number;
  frontmatterDescChars: number;
  frontmatterIndexChars: number;
  frontmatterIndexTokens: number;
  description: string;
  text: string;
  targetBodyLines: number;
  targetFrontmatterTokens: number;
  compactionNote: string;
}

interface CompactionAction {
  id: string;
  title: string;
  layer: 'prompt' | 'mcp' | 'skills';
  currentPerTurnTokens: number;
  targetPerTurnTokens: number;
  savings20Turns: number;
  files: string[];
  rationale: string;
}

interface AgentContextInventory {
  generatedAt: string;
  benchmarkNote: string;
  promptInjections: AgentPromptInjection[];
  mcpTools: AgentMcpTool[];
  skills: AgentSkillEntry[];
  compactionPlan: CompactionAction[];
  summary: {
    everyTurnPromptChars: number;
    everyTurnPromptTokens: number;
    turn1ExtraPromptChars: number;
    turn1ExtraPromptTokens: number;
    periodic8PromptChars: number;
    periodic8PromptTokens: number;
    mcpTotalChars: number;
    mcpTotalTokens: number;
    mcpToolCount: number;
    skillIndexChars: number;
    skillIndexTokens: number;
    skillFileCount: number;
    skillEntryCount: number;
    skillTotalLines: number;
    skillTotalChars: number;
    skillTotalTokens: number;
    turn1TotalChars: number;
    turn1TotalTokens: number;
    resumedTurnTotalChars: number;
    resumedTurnTotalTokens: number;
    session20TurnsTokens: number;
    targetResumedTurnTokens: number;
    targetTurn1Tokens: number;
    targetSession20TurnsTokens: number;
  };
}

type ContextView = 'all' | 'prompts' | 'mcp' | 'skills' | 'plan';

export interface AgentContextPageHandle {
  load(): Promise<void>;
}

const byId = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing Agent Context element #${id}`);
  return el as T;
};

const esc = (v: unknown): string =>
  String(v ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] || ch));

const fmt = (n: number): string => n.toLocaleString('en-US');

const cadenceClass = (c: AgentPromptInjection['cadence']): string => {
  if (c === 'every-turn') return 'is-every';
  if (c === 'turn-1') return 'is-turn1';
  if (c === 'every-8-turns') return 'is-periodic';
  return 'is-cond';
};

const skillKindLabel = (k: AgentSkillEntry['kind']): [string, string] => {
  if (k === 'bundled') return ['Bundled', 'is-bundled'];
  if (k === 'module') return ['Module', 'is-module'];
  if (k === 'module-companion') return ['Module doc', 'is-companion'];
  return ['Companion', 'is-companion'];
};

export function createAgentContextPage(): AgentContextPageHandle {
  const page = byId('page-context');
  const rail = byId('contextList');
  const shown = byId('contextShown');
  const kpis = byId('contextKpis');
  const budgetCard = byId('contextBudget');
  const benchmark = byId('contextBenchmark');
  const promptsSec = byId('ctxSecPrompts');
  const mcpSec = byId('ctxSecMcp');
  const skillsSec = byId('ctxSecSkills');
  const planSec = byId('ctxSecPlan');

  let view: ContextView = 'all';
  let turns = 20;
  let data: AgentContextInventory | null = null;
  let pending: Promise<void> | null = null;

  const syncView = (): void => {
    rail.querySelectorAll<HTMLElement>('[data-ctx-view]').forEach((b) => {
      b.setAttribute('aria-current', String(b.dataset.ctxView === view));
    });
    promptsSec.hidden = view !== 'all' && view !== 'prompts';
    mcpSec.hidden = view !== 'all' && view !== 'mcp';
    skillsSec.hidden = view !== 'all' && view !== 'skills';
    planSec.hidden = view !== 'all' && view !== 'plan';
  };

  const renderRail = (inv: AgentContextInventory): void => {
    const items: Array<{ id: ContextView; title: string; sub: string; count: string }> = [
      { id: 'all', title: 'Overview & totals', sub: 'All layers combined', count: `${fmt(inv.summary.resumedTurnTotalTokens)}t` },
      { id: 'prompts', title: 'Agent guidance', sub: 'Per-turn & turn-1 notes', count: String(inv.promptInjections.length) },
      { id: 'mcp', title: 'MCP tool schemas', sub: 'Local clanker stdio tools', count: String(inv.mcpTools.length) },
      { id: 'skills', title: 'Bundled & module skills', sub: 'SKILL.md + companions', count: String(inv.skills.length) },
      { id: 'plan', title: 'Compaction plan', sub: 'Ranked token savings', count: String(inv.compactionPlan.length) },
    ];
    rail.innerHTML =
      '<h2>Context layers</h2>' +
      items
        .map(
          (item) => `<button class="item" data-ctx-view="${item.id}" aria-current="${view === item.id}">
            <div class="item-row"><b>${esc(item.title)}</b><span class="item-ct">${esc(item.count)}</span></div>
            <span>${esc(item.sub)}</span>
          </button>`,
        )
        .join('');
  };

  const renderBudgetSimulator = (inv: AgentContextInventory): void => {
    const s = inv.summary;
    const mcpPct = Math.round((s.mcpTotalTokens / Math.max(1, s.resumedTurnTotalTokens)) * 100);
    const skillPct = Math.round((s.skillIndexTokens / Math.max(1, s.resumedTurnTotalTokens)) * 100);
    const promptPct = Math.max(0, 100 - mcpPct - skillPct);

    const periodicHits = Math.floor((turns - 1) / 8);
    const curTotal = s.turn1TotalTokens + Math.max(0, turns - 1) * s.resumedTurnTotalTokens + periodicHits * s.periodic8PromptTokens;
    const tgtTotal = s.targetTurn1Tokens + Math.max(0, turns - 1) * s.targetResumedTurnTokens;
    const saved = Math.max(0, curTotal - tgtTotal);
    const savedPct = curTotal > 0 ? Math.round((saved / curTotal) * 100) : 0;
    const targetBarPct = curTotal > 0 ? Math.max(4, Math.round((tgtTotal / curTotal) * 100)) : 0;

    budgetCard.innerHTML = `
      <div>
        <div class="ctx-budget-title">
          <strong>Always-on per-turn breakdown (resumed turn)</strong>
          <span>~${fmt(s.resumedTurnTotalTokens)} tok · ${fmt(s.resumedTurnTotalChars)} chars</span>
        </div>
        <div class="ctx-stack-bar" role="img" aria-label="MCP ${mcpPct}%, Skills index ${skillPct}%, Agent guidance ${promptPct}%">
          <div class="ctx-seg-mcp" style="width:${mcpPct}%"></div>
          <div class="ctx-seg-skills" style="width:${skillPct}%"></div>
          <div class="ctx-seg-prompt" style="width:${promptPct}%"></div>
        </div>
        <div class="ctx-legend">
          <span><i class="ctx-seg-mcp"></i>MCP schemas: ~${fmt(s.mcpTotalTokens)} tok (${mcpPct}%)</span>
          <span><i class="ctx-seg-skills"></i>Skill index: ~${fmt(s.skillIndexTokens)} tok (${skillPct}%)</span>
          <span><i class="ctx-seg-prompt"></i>Guidance: ~${fmt(s.everyTurnPromptTokens)} tok (${promptPct}%)</span>
        </div>
      </div>
      <div class="ctx-sim">
        <div class="ctx-sim-head">
          <strong>Cumulative session tax (${turns} ${turns === 1 ? 'turn' : 'turns'})</strong>
          <output id="ctxSimSaved">-${fmt(saved)} tok (-${savedPct}%)</output>
        </div>
        <input id="ctxTurnsSlider" type="range" min="1" max="50" value="${turns}" aria-label="Simulate session turn count" />
        <div class="ctx-sim-bars">
          <div class="ctx-sim-row">
            <span>Today</span>
            <div class="ctx-sim-track"><div class="ctx-sim-fill" style="width:100%"></div></div>
            <span>~${fmt(curTotal)}</span>
          </div>
          <div class="ctx-sim-row">
            <span>Compacted</span>
            <div class="ctx-sim-track"><div class="ctx-sim-fill is-target" style="width:${targetBarPct}%"></div></div>
            <span>~${fmt(tgtTotal)}</span>
          </div>
        </div>
      </div>
    `;

    const slider = budgetCard.querySelector<HTMLInputElement>('#ctxTurnsSlider');
    slider?.addEventListener('input', () => {
      turns = Number(slider.value);
      renderBudgetSimulator(inv);
    });
  };

  const renderAll = (inv: AgentContextInventory): void => {
    const s = inv.summary;
    const recurringReductionPct = Math.round(((s.resumedTurnTotalTokens - s.targetResumedTurnTokens) / Math.max(1, s.resumedTurnTotalTokens)) * 100);
    shown.textContent = `~${fmt(s.turn1TotalTokens)} tok Turn 1 · ~${fmt(s.resumedTurnTotalTokens)} tok/turn`;

    kpis.innerHTML = `
      <div class="ctx-kpi">
        <span class="ctx-kpi-lbl">Turn 1 harness total</span>
        <span class="ctx-kpi-val">~${fmt(s.turn1TotalTokens)} tok</span>
        <span class="ctx-kpi-sub">${fmt(s.turn1TotalChars)} chars</span>
      </div>
      <div class="ctx-kpi">
        <span class="ctx-kpi-lbl">Every resumed turn</span>
        <span class="ctx-kpi-val">~${fmt(s.resumedTurnTotalTokens)} tok</span>
        <span class="ctx-kpi-sub">${fmt(s.resumedTurnTotalChars)} chars</span>
      </div>
      <div class="ctx-kpi">
        <span class="ctx-kpi-lbl">20-turn session tax</span>
        <span class="ctx-kpi-val">~${fmt(s.session20TurnsTokens)} tok</span>
        <span class="ctx-kpi-sub">incl. 2× periodic shapes</span>
      </div>
      <div class="ctx-kpi">
        <span class="ctx-kpi-lbl">On-demand skills</span>
        <span class="ctx-kpi-val">${s.skillFileCount} files</span>
        <span class="ctx-kpi-sub">${fmt(s.skillTotalLines)} lines · ~${fmt(s.skillTotalTokens)} tok</span>
      </div>
      <div class="ctx-kpi is-accent">
        <span class="ctx-kpi-lbl">Compacted target</span>
        <span class="ctx-kpi-val">~${fmt(s.targetResumedTurnTokens)} tok/turn</span>
        <span class="ctx-kpi-sub">-${recurringReductionPct}% recurring overhead</span>
      </div>
    `;

    renderBudgetSimulator(inv);
    benchmark.innerHTML = `<strong>Benchmark:</strong> ${esc(inv.benchmarkNote)}`;

    promptsSec.innerHTML = `
      <div class="ctx-sec-head">
        <h2>Agent guidance notes (${inv.promptInjections.length})</h2>
        <span>Every turn: ${fmt(s.everyTurnPromptChars)} chars (~${fmt(s.everyTurnPromptTokens)} tok) · Turn 1 extra: +${fmt(s.turn1ExtraPromptChars)} chars (~${fmt(s.turn1ExtraPromptTokens)} tok)</span>
      </div>
      <div class="ctx-table-card"><div class="table-wrap">
        <table class="ctx-table">
          <thead>
            <tr>
              <th>Guidance note &amp; verbatim text</th>
              <th>Cadence</th>
              <th class="ctx-num">Lines</th>
              <th class="ctx-num">Chars</th>
              <th class="ctx-num">~Tok</th>
              <th class="ctx-num">Target</th>
              <th>Compaction opportunity</th>
            </tr>
          </thead>
          <tbody>
            ${inv.promptInjections
              .map(
                (p) => `<tr>
                  <td>
                    <div class="ctx-item-name">${esc(p.name)}</div>
                    <div class="ctx-item-path">${esc(p.source)}</div>
                    <details class="ctx-details"><summary>Inspect verbatim text</summary><pre>${esc(p.text)}</pre></details>
                  </td>
                  <td><span class="ctx-pill ${cadenceClass(p.cadence)}">${esc(p.cadenceLabel)}</span></td>
                  <td class="ctx-num">${p.lines}</td>
                  <td class="ctx-num">${fmt(p.chars)}</td>
                  <td class="ctx-num">${fmt(p.tokens)}</td>
                  <td class="ctx-num">${fmt(p.targetTokens)}</td>
                  <td class="ctx-note">${esc(p.compactionNote)}</td>
                </tr>`,
              )
              .join('')}
          </tbody>
        </table>
      </div></div>
    `;

    const sortedMcp = [...inv.mcpTools].sort((a, b) => b.schemaChars - a.schemaChars);
    mcpSec.innerHTML = `
      <div class="ctx-sec-head">
        <h2>Local MCP tool schemas (${inv.mcpTools.length} tools · sent every turn)</h2>
        <span>Total: ${fmt(s.mcpTotalChars)} chars (~${fmt(s.mcpTotalTokens)} tok/turn) → target ~${fmt(inv.mcpTools.reduce((acc, t) => acc + t.targetTokens, 0))} tok/turn</span>
      </div>
      <div class="ctx-table-card"><div class="table-wrap">
        <table class="ctx-table">
          <thead>
            <tr>
              <th>Tool &amp; JSON schema</th>
              <th class="ctx-num">Desc chars</th>
              <th class="ctx-num">Schema chars</th>
              <th class="ctx-num">~Tok/turn</th>
              <th class="ctx-num">Target</th>
              <th>Gating &amp; compaction opportunity</th>
            </tr>
          </thead>
          <tbody>
            ${sortedMcp
              .map(
                (t) => `<tr>
                  <td>
                    <div class="ctx-item-name"><code>${esc(t.name)}</code> · ${esc(t.title)}</div>
                    <div class="ctx-item-path">${esc(t.source)}</div>
                    <details class="ctx-details"><summary>Inspect JSON schema</summary><pre>${esc(t.schemaJson)}</pre></details>
                  </td>
                  <td class="ctx-num">${fmt(t.descChars)}</td>
                  <td class="ctx-num">${fmt(t.schemaChars)}</td>
                  <td class="ctx-num">${fmt(t.schemaTokens)}</td>
                  <td class="ctx-num">${fmt(t.targetTokens)}</td>
                  <td class="ctx-note">${esc(t.conditionalOpportunity)}</td>
                </tr>`,
              )
              .join('')}
          </tbody>
        </table>
      </div></div>
    `;

    const sortedSkills = [...inv.skills].sort((a, b) => b.chars - a.chars);
    skillsSec.innerHTML = `
      <div class="ctx-sec-head">
        <h2>Bundled &amp; optional module skills (${inv.skills.length} files · ${s.skillEntryCount} SKILL.md indexes)</h2>
        <span>Always-on frontmatter index: ${fmt(s.skillIndexChars)} chars (~${fmt(s.skillIndexTokens)} tok/turn) · Full on-demand library: ${fmt(s.skillTotalLines)} lines / ~${fmt(s.skillTotalTokens)} tok</span>
      </div>
      <div class="ctx-table-card"><div class="table-wrap">
        <table class="ctx-table">
          <thead>
            <tr>
              <th>Skill file &amp; contents</th>
              <th>Kind</th>
              <th class="ctx-num">Lines (body)</th>
              <th class="ctx-num">Index ~tok</th>
              <th class="ctx-num">Full ~tok</th>
              <th class="ctx-num">Target lines</th>
              <th>Compaction opportunity</th>
            </tr>
          </thead>
          <tbody>
            ${sortedSkills
              .map((sk) => {
                const [kindLbl, kindCls] = skillKindLabel(sk.kind);
                return `<tr>
                  <td>
                    <div class="ctx-item-name">${esc(sk.name)}</div>
                    <div class="ctx-item-path">${esc(sk.file)}</div>
                    <details class="ctx-details"><summary>Read Markdown (${sk.totalLines} lines, ${fmt(sk.chars)} chars)</summary><pre>${esc(sk.text)}</pre></details>
                  </td>
                  <td><span class="ctx-pill ${kindCls}">${esc(kindLbl)}</span></td>
                  <td class="ctx-num">${sk.totalLines} (${sk.bodyLines})</td>
                  <td class="ctx-num">${sk.frontmatterIndexTokens ? fmt(sk.frontmatterIndexTokens) : '—'}</td>
                  <td class="ctx-num">${fmt(sk.tokens)}</td>
                  <td class="ctx-num">${sk.targetBodyLines}</td>
                  <td class="ctx-note">${esc(sk.compactionNote)}</td>
                </tr>`;
              })
              .join('')}
          </tbody>
        </table>
      </div></div>
    `;

    const sortedPlan = [...inv.compactionPlan].sort((a, b) => b.savings20Turns - a.savings20Turns);
    planSec.innerHTML = `
      <div class="ctx-sec-head">
        <h2>Prioritized compaction plan</h2>
        <span>20-turn total: ~${fmt(s.session20TurnsTokens)} → ~${fmt(s.targetSession20TurnsTokens)} tok (-${Math.round(((s.session20TurnsTokens - s.targetSession20TurnsTokens) / Math.max(1, s.session20TurnsTokens)) * 100)}%)</span>
      </div>
      <div class="ctx-plan-grid">
        ${sortedPlan
          .map((item, idx) => {
            const perTurn = item.currentPerTurnTokens
              ? `${fmt(item.currentPerTurnTokens)} → ${fmt(item.targetPerTurnTokens)} tok/turn`
              : 'On-demand load';
            return `<article class="ctx-plan-card">
              <div class="ctx-plan-top">
                <div class="ctx-plan-title">
                  <span class="ctx-pill ${item.layer === 'mcp' ? 'is-every' : item.layer === 'prompt' ? 'is-turn1' : 'is-bundled'}">#${idx + 1} · ${esc(item.layer)}</span>
                  <span>${esc(item.title)}</span>
                </div>
                <span class="ctx-plan-save">~${fmt(item.savings20Turns)} tok saved / 20 turns (${perTurn})</span>
              </div>
              <p class="ctx-note" style="margin:0;max-width:none">${esc(item.rationale)}</p>
              <div class="ctx-plan-files">${item.files.map((f) => `<code>${esc(f)}</code>`).join('')}</div>
            </article>`;
          })
          .join('')}
      </div>
    `;

    renderRail(inv);
    syncView();
    page.dataset.contextReady = '1';
  };

  rail.addEventListener('click', (e: MouseEvent) => {
    const btn = (e.target instanceof Element ? e.target : null)?.closest<HTMLElement>('[data-ctx-view]');
    if (!btn?.dataset.ctxView) return;
    view = btn.dataset.ctxView as ContextView;
    syncView();
  });

  const load = async (): Promise<void> => {
    if (data) return;
    if (pending) return pending;
    pending = fetch('/atlas/agent-context.json', { cache: 'no-cache' })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        data = (await res.json()) as AgentContextInventory;
        renderAll(data);
      })
      .catch((err) => {
        pending = null;
        shown.textContent = 'Unavailable';
        benchmark.textContent = `Could not load agent context inventory: ${err instanceof Error ? err.message : String(err)}`;
      });
    return pending;
  };

  return { load };
}
