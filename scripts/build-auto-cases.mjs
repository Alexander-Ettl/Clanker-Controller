#!/usr/bin/env node
// Runs the real Auto router on example prompts with Clef's reply stubbed, and writes what it built into
// docs/model-selector-flow.html, so the Atlas shows the true payload shape. No network, no CLI.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const { Router } = require(path.join(root, 'ai-chat-panel', 'lib', 'routing.js'));
const { continuedPrompt } = require(path.join(root, 'ai-chat-panel', 'lib', 'routing-runtime.js'));
const page = path.join(root, 'docs', 'model-selector-flow.html');

const fleet = [
  { id: 'claude-opus-5-5-high', description: 'Top-tier terminal debugging, architecture & frontend UI', model: 'claude-opus-5-5', agent: 'claude', effort: 'high', label: 'Claude Opus 5.5 High', context: 200000, vision: true },
  { id: 'claude-sonnet-5-5-high', description: 'Balanced everyday coding, writing and UI work', model: 'claude-sonnet-5-5', agent: 'claude', effort: 'high', label: 'Claude Sonnet 5.5 High', context: 200000, vision: true },
  { id: 'gemini-4-neon-high', description: 'Frontier coding, agentic tool use & reasoning with fast efficiency (1M ctx)', model: 'gemini-4-neon-high', agent: 'gemini', effort: 'high', label: 'Gemini 4 Neon High', context: 1000000, vision: true },
  { id: 'gemini-3.8-flash-high', description: 'Very fast, low-cost model for docs, research & quick edits', model: 'gemini-3.8-flash-high', agent: 'gemini', effort: 'high', label: 'Gemini 3.8 Flash High', context: 1000000, vision: true },
  { id: 'gpt-6.2-sol-high', description: 'Strong backend and agentic coding generalist', model: 'gpt-6.2-sol', agent: 'codex', effort: 'high', label: 'GPT-6.2 Sol High', context: 272000, vision: true },
];
const project = { project: '~/dev/clanker-controller', project_name: 'Clanker Controller', stack: ['JavaScript', 'VS Code extension'], language: 'en' };
const byId = (id) => fleet.find((m) => m.id === id);
const left = (pct) => ({ remaining: pct });
// Clef answers what kind of work it is (one of the benchmark focuses) and how demanding; Clanker picks the model.
const decision = (focus, confidence, complexity, focus_probabilities, extra = {}) => ({ focus, confidence, complexity, focus_probabilities, needs_vision: false, needs_long_context: false, continuation: true, ...extra });

const cases = [
  {
    id: 'email', title: 'Routine writing', sent: 'Draft an email to the client about the delay',
    quotas: { claude: left(72), gemini: left(88), codex: left(64) },
    clef: decision('writing', 0.86, 0.33, { writing: 0.86, language: 0.05, general: 0.04 }),
    notes: ['Clef only answers what kind of work this is (writing) and how demanding it is (routine). It never sees model names, scores or prices.', 'Routine work lets every model within 20 points of the best writing score count as good enough, so Clanker takes the cheapest of them: Flash.'],
  },
  {
    id: 'race', title: 'Expert debugging', sent: 'Find the race condition that loses queued turns',
    previous: 'claude-sonnet-5-5-high', recent: [{ role: 'user', text: 'Two prompts sent while a run is active sometimes vanish' }, { role: 'assistant', text: 'I can reproduce it with three queued turns. The queue drains before the new turn is saved.' }],
    quotas: { claude: left(72), gemini: left(88), codex: left(64) },
    clef: decision('backend', 0.91, 1, { backend: 0.91, build: 0.04, devops: 0.02 }),
    notes: ['Clef rates hard debugging as expert backend work, where only models within 5 points of the leader count, so price matters less. Neon leads.', 'The chat already runs on Claude and Opus is almost as good, so Clanker keeps the Claude session instead of a full handoff.', 'recent_work supplies context for the vague words in the request; it is not the task.'],
  },
  {
    id: 'continue', title: 'Continue after the limit', sent: 'continue',
    previous: 'claude-opus-5-5-high', chat: [{ role: 'user', text: 'Build the settings page with a Models tab and a usage chart' }, { role: 'assistant', text: 'Usage limit reached. Resets at 18:40.' }],
    quotas: { claude: left(0), gemini: left(64), codex: left(41) },
    clef: decision('build', 0.82, 0.67, { build: 0.82, visual: 0.09, backend: 0.05 }),
    notes: ['The prompt was only "continue", so Auto routes on your last real prompt. The CLI still receives "continue".', 'Claude is out of usage and is dropped before Clanker compares the models.', 'Sol is a different CLI than the chat\'s Claude session, so Clanker starts a new session with a briefing.'],
  },
  {
    id: 'screenshot', title: 'Screenshot attached', sent: 'The send button is misaligned in this screenshot',
    screenshot: true,
    quotas: { claude: left(72), gemini: left(88), codex: left(64) },
    clef: decision('visual', 0.8, 0.33, { visual: 0.8, backend: 0.12, general: 0.03 }, { needs_vision: true }),
    notes: ['Clef also receives the image, shrunk to a JPEG. Only models that can see images stay in.', 'A misaligned button is UI work, so Clef answers visual. A screenshot alone would not make a task visual design.'],
  },
];

async function run(c) {
  const secrets = { get: async (k) => (k === 'routingCloudflareAccount' ? 'a'.repeat(32) : 'unused-example-key') };
  let usage = {};
  const router = new Router({ getConfig: () => ({ router_mode: 'auto' }), secrets, store: { get: () => usage, set: (u) => { usage = u; } }, log: () => {} });
  let sent;
  router.call = async (_tier, request) => { sent = request; return c.clef; };
  router.image = async () => '<base64 JPEG, 1024 px wide>';
  const messages = c.chat || c.recent || [];
  const prompt = c.chat ? continuedPrompt(c.chat, c.sent) : c.sent;
  const result = await router.route({ prompt, ...project, recent_work: messages, previous: c.previous && byId(c.previous), screenshot: !!c.screenshot, turns_since_switch: 0 }, fleet, c.quotas);
  const clefSees = sent;
  return { id: c.id, title: c.title, sent: c.sent, routedOn: prompt, notes: c.notes, clefSees, clefAnswers: c.clef, clankerDecides: (({ latency_ms, ...rest }) => rest)(JSON.parse(JSON.stringify(result))) };
}

const out = [];
for (const c of cases) out.push(await run(c));
const json = JSON.stringify(out, null, 2).replace(/</g, '\\u003c');
const html = fs.readFileSync(page, 'utf8');
const start = '<script type="application/json" id="autoCases">';
const next = html.replace(new RegExp(`${start}[\\s\\S]*?</script>`), () => `${start}\n${json}\n</script>`);
if (next === html && !html.includes(start)) throw new Error('autoCases block missing in ' + page);
fs.writeFileSync(page, next);
console.log(`wrote ${out.length} cases (${json.length} bytes)`);
