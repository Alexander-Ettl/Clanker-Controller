'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Router } = require('../lib/routing');
const {
  normalizeSkillPrefs,
  isSkillAutoExcludedByDefault,
  isSkillAutoEnabled,
} = require('../lib/skill-prefs');
const { reconcileSkillPins } = require('../lib/composer-layout');
const {
  LIMITS,
  shouldMatchSkills,
  eligibleSkills,
  buildSkillQuestion,
  alreadyUsedSkillsInSession,
  readSkillChoice,
  decideSkill,
  resolvePiggybackedSkill,
  matchSkillStandalone,
} = require('../lib/skill-matcher');

const SAMPLE_SKILLS = [
  { name: '2d-visual-design', description: 'Design, refine, and visually verify 2D layouts for apps, websites, slides, and diagrams.', origin: 'global' },
  { name: 'solidcraft-modeling', description: 'Build a new 3D solid part, enclosure, bracket, plate, or flange in SolidCraft CAD.', origin: 'global' },
  { name: 'council', description: 'Convene independent Claude, Codex and Gemini reviewers for a council decision.', origin: 'global' },
  { name: 'claude-config-sync', description: 'Cross-platform developer environment syncer and doctor.', origin: 'global' },
  { name: 'custom-no-auto', description: 'Manual-only workflow.', disableModelInvocation: true, origin: 'workspace' },
  { name: 'empty-desc', description: '', origin: 'global' },
];

test('default auto-exclusion rules and explicit user overrides', () => {
  assert.equal(isSkillAutoExcludedByDefault(SAMPLE_SKILLS[0]), false);
  assert.equal(isSkillAutoExcludedByDefault(SAMPLE_SKILLS[1]), false);
  assert.equal(isSkillAutoExcludedByDefault(SAMPLE_SKILLS[2]), true, 'council is excluded by default');
  assert.equal(isSkillAutoExcludedByDefault(SAMPLE_SKILLS[3]), true, 'claude-config-sync is excluded by default');
  assert.equal(isSkillAutoExcludedByDefault(SAMPLE_SKILLS[4]), true, 'disableModelInvocation is excluded by default');

  assert.equal(isSkillAutoEnabled(SAMPLE_SKILLS[0], {}), true);
  assert.equal(isSkillAutoEnabled(SAMPLE_SKILLS[2], {}), false);
  assert.equal(isSkillAutoEnabled(SAMPLE_SKILLS[0], { '2d-visual-design': false }), false, 'explicit opt-out disables skill');
  assert.equal(isSkillAutoEnabled(SAMPLE_SKILLS[2], { council: true }), true, 'explicit opt-in enables excluded skill');

  const prefs = normalizeSkillPrefs({ favorites: ['2d-visual-design'], autoMatch: { council: true, '2d-visual-design': false, bogus: 'yes' } });
  assert.deepEqual(prefs.autoMatch, { council: true, '2d-visual-design': false });
});

test('reconcileSkillPins migrates skillPrefs.autoMatch when a skill is renamed', () => {
  const result = reconcileSkillPins({
    layout: { pins: ['skill:web-frontend-design'], pinsRight: [] },
    skills: [{ name: '2d-visual-design', replaces: ['web-frontend-design'] }],
    skillPrefs: { favorites: ['web-frontend-design'], icons: {}, autoMatch: { 'web-frontend-design': false } },
  });
  assert.equal(result.skillPrefsChanged, true);
  assert.deepEqual(result.skillPrefs.autoMatch, { '2d-visual-design': false });
});

test('shouldMatchSkills skips slash commands, manual skills, and short acknowledgements', () => {
  assert.equal(shouldMatchSkills('/plan build a feature').skip, true);
  assert.equal(shouldMatchSkills('use skill 2d-visual-design\n\nRedesign the header').skip, true);
  assert.equal(shouldMatchSkills('continue').skip, true);
  assert.equal(shouldMatchSkills('yes looks good thanks').skip, true);
  assert.equal(shouldMatchSkills('ok').skip, true);
  assert.equal(shouldMatchSkills('Build a new settings dashboard layout', { compact: true }).skip, true);
  assert.equal(shouldMatchSkills('Build a new settings dashboard layout', { restartRecovery: true }).skip, true);
  assert.equal(shouldMatchSkills('Design a clean dashboard card layout for our analytics page').skip, false);
  assert.equal(shouldMatchSkills('> Earlier answer\n\nRedesign the hero section spacing and typography').skip, false);
  assert.equal(shouldMatchSkills('> Long quoted text here from an earlier reply\n\nyes').skip, true, 'quoted text does not make a bare yes substantive');
});

test('eligibleSkills filters defaults, overrides, and descriptionless entries', () => {
  const defaultList = eligibleSkills(SAMPLE_SKILLS, {});
  assert.deepEqual(defaultList.map((s) => s.name), ['2d-visual-design', 'solidcraft-modeling']);

  const customList = eligibleSkills(SAMPLE_SKILLS, { autoMatch: { council: true, 'solidcraft-modeling': false } });
  assert.deepEqual(customList.map((s) => s.name), ['2d-visual-design', 'council']);

  const q = buildSkillQuestion(defaultList);
  assert.equal(q.type, 'choice');
  assert.ok(q.criteria.none);
  assert.ok(q.criteria['2d-visual-design']);
  assert.ok(q.criteria['solidcraft-modeling']);
  assert.equal(buildSkillQuestion([]), null);
});

test('alreadyUsedSkillsInSession deduplicates within the active CLI session only', () => {
  const messages = [
    { role: 'user', agent: 'codex', text: 'use skill solidcraft-modeling\n\nMake a bracket' },
    { role: 'assistant', agent: 'codex', text: 'Done' },
    { role: 'user', agent: 'claude', text: 'Redesign the sidebar', autoSkill: { name: '2d-visual-design', confidence: 0.91 } },
    { role: 'assistant', agent: 'claude', text: 'Updated' },
  ];
  assert.deepEqual([...alreadyUsedSkillsInSession(messages, 'claude', 'continue')], ['2d-visual-design']);
  assert.deepEqual([...alreadyUsedSkillsInSession(messages, 'claude', 'new')], []);
  assert.deepEqual([...alreadyUsedSkillsInSession(messages, 'codex', 'continue')], [], 'stops when another agent ran more recently');

  const compacted = [
    ...messages,
    { role: 'user', compact: true, text: 'compact' },
    { role: 'user', agent: 'claude', text: 'Next task' },
  ];
  assert.deepEqual([...alreadyUsedSkillsInSession(compacted, 'claude', 'continue')], [], 'stops at compaction boundary');
});

test('readSkillChoice and decideSkill enforce confidence, margin, none, and dedup gates', () => {
  const names = ['2d-visual-design', 'solidcraft-modeling'];

  // Clear match passes
  const good = readSkillChoice({ choice: '2d-visual-design', probabilities: { '2d-visual-design': 0.88, none: 0.09, 'solidcraft-modeling': 0.03 } }, names);
  assert.deepEqual(decideSkill(good), { name: '2d-visual-design', confidence: 0.88 });

  // None wins -> attach nothing
  const nonePick = readSkillChoice({ choice: 'none', probabilities: { none: 0.84, '2d-visual-design': 0.12, 'solidcraft-modeling': 0.04 } }, names);
  assert.equal(decideSkill(nonePick), null);

  // Below minProbability (0.75) -> attach nothing
  const lowConf = readSkillChoice({ choice: '2d-visual-design', probabilities: { '2d-visual-design': 0.72, none: 0.22, 'solidcraft-modeling': 0.06 } }, names);
  assert.equal(decideSkill(lowConf), null);

  // Ambiguous margin vs runner-up (< 0.20) -> attach nothing
  const close = readSkillChoice({ choice: '2d-visual-design', probabilities: { '2d-visual-design': 0.56, 'solidcraft-modeling': 0.41, none: 0.03 } }, names);
  assert.equal(decideSkill(close), null);

  // Margin vs none too small (< 0.20) -> attach nothing
  const closeToNone = readSkillChoice({ choice: '2d-visual-design', probabilities: { '2d-visual-design': 0.76, none: 0.60, 'solidcraft-modeling': 0.01 } }, names);
  assert.equal(decideSkill(closeToNone), null);

  // Already used in this session -> suppress re-attaching
  assert.equal(decideSkill(good, { alreadyUsed: new Set(['2d-visual-design']) }), null);

  // Unknown skill id outside allowlist -> ignored
  const unknown = readSkillChoice({ choice: 'hallucinated-skill', probabilities: { 'hallucinated-skill': 0.99 } }, names);
  assert.equal(unknown, null);
});

test('Router.route piggybacks questions.skill into a single System-One forward pass', async () => {
  let calls = 0;
  let capturedQuestions = null;
  const models = [
    { id: 'claude:sonnet', agent: 'claude', model: 'sonnet', label: 'Claude Sonnet', vision: true, context: 200000 },
    { id: 'codex:gpt', agent: 'codex', model: 'gpt-5', label: 'Codex GPT', vision: true, context: 200000 },
  ];
  const localDecision = {
    async decide(payload) {
      calls++;
      capturedQuestions = Object.keys(payload.questions);
      return {
        answers: {
          focus: { choice: 'visual', probabilities: { visual: 0.86, general: 0.14 }, confidence: 0.8 },
          complexity: { score: 1.5 },
          needs_vision: { noul: 0.05 },
          needs_long_context: { noul: 0.1 },
          continuation: { noul: 0.9 },
          skill: { choice: '2d-visual-design', probabilities: { '2d-visual-design': 0.91, none: 0.07, 'solidcraft-modeling': 0.02 } },
        },
      };
    },
  };
  const router = new Router({
    getDecisionBackend: () => 'local',
    getLocalDecisionModel: () => 'h2o-lightning-4b',
    localDecision,
    getConfig: () => ({ router_mode: 'auto', logging: false }),
  });

  const eligible = eligibleSkills(SAMPLE_SKILLS, {});
  const decision = await router.route({
    prompt: 'Redesign the analytics dashboard cards with better visual hierarchy',
    project: '/tmp/app',
    skill_question: buildSkillQuestion(eligible),
  }, models);

  assert.equal(calls, 1, 'piggybacks in a single System-One forward pass');
  assert.ok(capturedQuestions.includes('skill'));
  assert.equal(decision.benchmark_focus, 'visual');
  assert.ok(models.some((m) => m.id === decision.pick));
  const matched = resolvePiggybackedSkill(decision.skill_answer, eligible);
  assert.deepEqual(matched, { name: '2d-visual-design', confidence: 0.91 });
});

test('matchSkillStandalone routes manual-model turns via Local Decision or Cloudflare Clef and fails open', async () => {
  const eligible = eligibleSkills(SAMPLE_SKILLS, {});

  // Local decision backend
  const localRouter = new Router({
    getDecisionBackend: () => 'local',
    getLocalDecisionModel: () => 'h2o-lightning-4b',
    localDecision: {
      async decide(payload) {
        assert.ok(payload.questions.skill.criteria['solidcraft-modeling']);
        assert.ok(payload.questions.skill.criteria.none);
        return {
          answers: {
            skill: { choice: 'solidcraft-modeling', probabilities: { 'solidcraft-modeling': 0.89, none: 0.08, '2d-visual-design': 0.03 } },
          },
        };
      },
    },
    getConfig: () => ({ router_mode: 'manual', logging: false, never_send: ['/tmp/private'] }),
  });
  const localHit = await matchSkillStandalone({
    router: localRouter,
    prompt: 'Model an aluminum mounting flange with four M4 countersunk holes in SolidCraft',
    project: '/tmp/private',
    eligible,
  });
  assert.deepEqual(localHit, { name: 'solidcraft-modeling', confidence: 0.89 }, 'local decision works even for private projects');

  // Cloudflare Clef backend respects privateProject and uses clef-flash
  let cfUrl = '';
  const cfRouter = new Router({
    getDecisionBackend: () => 'cloudflare',
    getConfig: () => ({ router_mode: 'manual', logging: false, never_send: ['/tmp/secret-proj'] }),
    secrets: {
      get: async (key) => (key === 'routingCloudflareAccount' ? 'a'.repeat(32) : key === 'routingCloudflareToken' ? 'tok' : ''),
    },
    fetchImpl: async (url) => {
      cfUrl = url;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          result: {
            answers: {
              skill: { choice: '2d-visual-design', probabilities: { '2d-visual-design': 0.86, none: 0.11, 'solidcraft-modeling': 0.03 } },
            },
            usage: { input_tokens: 420 },
          },
        }),
      };
    },
  });

  const skippedPrivate = await matchSkillStandalone({
    router: cfRouter,
    prompt: 'Redesign the landing page typography and layout grid',
    project: '/tmp/secret-proj',
    eligible,
  });
  assert.equal(skippedPrivate, null, 'cloud skill matcher skips private projects');
  assert.equal(cfUrl, '');

  const cfHit = await matchSkillStandalone({
    router: cfRouter,
    prompt: 'Redesign the landing page typography and layout grid',
    project: '/tmp/public-proj',
    eligible,
  });
  assert.deepEqual(cfHit, { name: '2d-visual-design', confidence: 0.86 });
  assert.match(cfUrl, /@cf\/cloudflare\/clef-flash$/);

  // Fail-open on backend error
  const brokenRouter = new Router({
    getDecisionBackend: () => 'local',
    localDecision: { async decide() { throw new Error('server crashed'); } },
    getConfig: () => ({ router_mode: 'manual', logging: false }),
  });
  const failOpen = await matchSkillStandalone({
    router: brokenRouter,
    prompt: 'Build a new UI layout for the billing page',
    project: '/tmp/public-proj',
    eligible,
  });
  assert.equal(failOpen, null, 'errors fail open without blocking turn');
});
