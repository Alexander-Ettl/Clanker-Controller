// People & Agents: the rail row and the popup (webview-src/scripts/people.ts, media/people.css) against a fake host.
// Screenshots: out/ui-review/people/. Nothing reaches a CLI, the daemon or the network.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(here, '..', 'out', 'ui-review', 'people');
fs.mkdirSync(outDir, { recursive: true });

const now = Date.UTC(2026, 11, 15, 21, 30);
const DOT = 'dot-0000-aaaa-1111';
const JONAS = 'jonas-0000-bbbb-2222';
const MIRA = 'mira-0000-cccc-3333';
const contacts = () => [
  { id: DOT, handle: 'my-dot', name: 'Research Dot', kind: 'agent', vendor: 'openai-dots', unread: 2, lastTs: now - 60e3, lastText: 'The flaky test in parser.rs fails on Windows only.', agent: { connected: true, lastActivityAt: now - 60e3, projects: ['p-clanker'], events: { subscribed: true, liveCount: 1, expiresAt: now + 86400e3 } } },
  { id: JONAS, handle: 'jonas', name: 'Jonas Weber', kind: 'person', email: 'jonas@example.com', unread: 0, lastTs: now - 3600e3, lastText: 'Skill: anki-deck-builder' },
  { id: MIRA, handle: 'mira', name: 'Mira', kind: 'person', unread: 0, lastTs: 0, lastText: '' },
];
const projects = [{ id: 'p-clanker', name: 'Clanker Controller' }, { id: 'p-site', name: 'Portfolio site' }, { id: 'p-visor', name: 'Visor' }];
const SAMPLE_PHOTO = 'data:image/svg+xml;utf8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 150"><defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#1b263b"/><stop offset="100%" stop-color="#0d4f4f"/></linearGradient></defs><rect width="240" height="150" fill="url(#bg)"/><rect x="34" y="28" width="172" height="94" rx="14" fill="#223650" stroke="#53d6a7" stroke-width="2"/><circle cx="88" cy="75" r="22" fill="#10a37f" opacity="0.88"/><rect x="124" y="57" width="62" height="12" rx="6" fill="#9debd2" opacity="0.85"/><rect x="124" y="79" width="44" height="10" rx="5" fill="#9debd2" opacity="0.45"/></svg>'
);
const initialThreads: Record<string, any[]> = {
  [DOT]: [
    { id: 'm1', ts: now - 7200e3, type: 'message', from: 'me', author: 'Gemini', text: 'Watch the parser refactor and tell me if CI breaks.', delivered: true, read: true, readBy: ['agent'], handled: null, reactions: [{ emoji: '👀', by: ['agent'], mine: false }], via: 'local' },
    { id: 'm2', ts: now - 3000e3, type: 'message', from: 'agent', text: 'CI passed on Linux and macOS. I opened a draft with two extra tests.', delivered: true, read: true, readBy: ['me', 'Claude'], handled: 'sent-to-chat', reactions: [{ emoji: '👍', by: ['Claude'], mine: false }], via: 'bridge' },
    { id: 'm3', ts: now - 60e3, type: 'message', from: 'agent', text: 'The flaky test in parser.rs fails on Windows only. Want me to file it, or should Claude look at the path handling first?', delivered: true, read: false, readBy: [], handled: null, reactions: [], via: 'bridge' },
    { id: 'j1', ts: now - 45e3, type: 'job-request', jobId: 'job-0001', requestId: 'req-0001', from: 'agent', projectId: 'p-clanker', summary: 'Run Windows path repro & inspect diff', prompt: 'Run cargo test -p clanker-core path_tests and report exact failing assertion.', provider: 'claude', model: 'claude-opus-4-6', maxRuntimeSec: 180, maxBudgetUsd: 0.5, toolScope: 'readonly', worktree: false, jobStatus: 'pending_approval', delivered: true, read: false, readBy: [], handled: null, reactions: [], via: 'bridge' },
    { id: 'm4', ts: now - 30e3, type: 'message', from: 'me', text: 'Check this housing layout and run the checklist.', attachments: [{ id: 'att-demo-1', name: 'housing-v2.png', mime: 'image/png', size: 184200, kind: 'image', previewUrl: SAMPLE_PHOTO }, { id: 'att-demo-2', name: 'ponytail.SKILL.md', mime: 'text/markdown', size: 3200, kind: 'skill' }], delivered: true, read: false, readBy: [], handled: null, reactions: [], via: 'local' },
  ],
  [JONAS]: [
    { id: 's1', ts: now - 86400e3, type: 'share', kind: 'chat', title: 'Fix Windows path handling', url: 'https://share.clanker.dev/s/abc123#k=secret', delivered: true, read: true, readBy: ['person'], handled: null, reactions: [{ emoji: '🎉', by: ['person'], mine: false }] },
    { id: 's2', ts: now - 3600e3, type: 'share', kind: 'skill', title: 'anki-deck-builder', url: 'https://share.clanker.dev/s/def456#k=secret', delivered: true, read: false, readBy: [], handled: null, reactions: [] },
    { id: 'n1', ts: now - 3500e3, type: 'message', from: 'me', text: 'Sent you the deck skill we talked about.', delivered: true, read: false, readBy: [], handled: null, reactions: [], via: 'local' },
  ],
  [MIRA]: [],
};

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['dark', 'light'] as const) {
    const threads = structuredClone(initialThreads);
    const { page, problems } = await openChat(browser, { width: 1000, height: 760, sidebar: true, reducedEffects: theme === 'light' });
    if (theme === 'light') await page.evaluate(() => { document.body.classList.remove('vscode-dark'); document.body.classList.add('vscode-light'); });
    // The fixture thread lives around `now`; presence ("Recently active") compares against the page clock.
    await page.clock.setSystemTime(now + 120e3);
    const settle = () => page.clock.runFor(400);
    const send = (data: any) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    const asked = async (action?: string) => page.evaluate((a) => (window as any).sent.filter((m: any) => m.type === 'people' && (!a || m.action === a)), action);
    const answer = async () => {
      const asks = await page.evaluate(() => { const w = window as any; const out = w.sent.filter((m: any) => m.type === 'people' && !m.__done); out.forEach((m: any) => { m.__done = true; }); return out; });
      for (const ask of asks) {
        let result: any = {};
        const thread = (id: string) => ({ items: threads[id] || [], unread: 0 });
        if (ask.action === 'load') result = { contacts: contacts(), unread: 2, projects, bridge: { available: true, running: true, url: 'http://127.0.0.1:47621/mcp', port: 47621 } };
        else if (ask.action === 'thread') result = { thread: thread(ask.contactId) };
        else if (ask.action === 'send') {
          const atts = Array.isArray(ask.attachments) ? ask.attachments.map((a: any) => ({ ...a, ...(a.kind === 'image' ? { previewUrl: SAMPLE_PHOTO } : {}) })) : [];
          if (Array.isArray(ask.skills)) for (const sk of ask.skills) atts.push({ id: `sk-${sk}`, name: `${sk}.SKILL.md`, mime: 'text/markdown', size: 2400, kind: 'skill' });
          threads[ask.contactId].push({ id: `x${Date.now()}`, ts: now, type: 'message', from: 'me', text: ask.text || '', ...(atts.length ? { attachments: atts } : {}), delivered: false, read: false, readBy: [], handled: null, reactions: [], via: 'local' });
          result = { thread: thread(ask.contactId) };
        }
        else if (ask.action === 'pickFiles') {
          result = { attachments: ask.imagesOnly
            ? [{ id: 'att-picked-photo', name: 'prototype-angle.png', mime: 'image/png', size: 92400, kind: 'image', previewUrl: SAMPLE_PHOTO }]
            : [{ id: 'att-picked-file', name: 'spec-notes.pdf', mime: 'application/pdf', size: 48200, kind: 'file' }] };
        }
        else if (ask.action === 'listSkills') result = { skills: [{ name: 'anki-deck-builder', description: 'Build Anki decks' }, { name: 'ponytail', description: 'Smallest change that solves it' }] };
        else if (ask.action === 'handle') { const item = threads[ask.contactId].find((i) => i.id === ask.ref); item.handled = ask.choice; item.read = true; if (!item.readBy.includes('me')) item.readBy.push('me'); result = { thread: thread(ask.contactId) }; }
        else if (ask.action === 'jobAction') {
          const item = threads[ask.contactId].find((i) => i.jobId === ask.jobId || i.id === ask.jobId);
          if (item) {
            if (ask.choice === 'decline') item.jobStatus = 'declined';
            else if (ask.choice === 'approve') { item.jobStatus = 'started'; item.modelUsed = item.model || 'claude-opus-4-6'; }
            item.read = true;
            if (!item.readBy.includes('me')) item.readBy.push('me');
          }
          result = { thread: thread(ask.contactId) };
        }
        else if (ask.action === 'react') {
          const item = threads[ask.contactId].find((i) => i.id === ask.ref);
          item.reactions ||= [];
          const existing = item.reactions.find((r: any) => r.emoji === ask.emoji);
          if (existing) {
            if (existing.by.includes('me')) { existing.by = existing.by.filter((w: string) => w !== 'me'); existing.mine = false; if (!existing.by.length) item.reactions = item.reactions.filter((r: any) => r !== existing); }
            else { existing.by.push('me'); existing.mine = true; }
          } else {
            item.reactions.push({ emoji: ask.emoji, by: ['me'], mine: true });
          }
          if (item.from !== 'me') { item.read = true; if (!item.readBy.includes('me')) item.readBy.push('me'); }
          result = { thread: thread(ask.contactId) };
        }
        else if (ask.action === 'connectAgent') result = { token: 'clk_SHOWNONCEabcdefghijklmnopqrstuvwx', url: 'http://127.0.0.1:47621/mcp', bridge: { available: true, running: true, url: 'http://127.0.0.1:47621/mcp' }, contact: contacts()[0] };
        else if (ask.action === 'pairAgent') result = theme === 'light' && !(globalThis as any).pairedOnce
          ? ((globalThis as any).pairedOnce = true, { funnel: { ok: false, step: 'enable-funnel', message: 'Funnel is not enabled for this tailnet yet. Allow it once in the Tailscale admin page that opens, then press Connect again.', actionUrl: 'https://login.tailscale.com/f/funnel?node=abc' }, contact: contacts()[0] })
          : { funnel: { ok: true, url: 'https://box.tail1234.ts.net', changed: true }, contact: contacts()[0], pairing: { code: 'K7PQ-4XZM', url: 'https://box.tail1234.ts.net/mcp', expiresAt: Date.now() + 600e3, chatgptUrl: 'https://chatgpt.com/plugins' } };
        else if (ask.action === 'shareSkill') result = { skills: [{ name: 'anki-deck-builder', description: 'Build Anki decks' }, { name: 'ponytail', description: 'Smallest change that solves it' }] };
        else result = { ok: true };
        await send({ type: 'peopleResult', action: ask.action, requestId: ask.requestId, ...result });
      }
    };

    // Rail row: the dock asks once at startup.
    await page.locator('#peopleDock').waitFor({ state: 'attached' });
    await answer();
    await page.locator('#peopleDock .people-av[data-contact]').first().waitFor();
    assert.equal(await page.locator('#peopleDock .people-av[data-contact]').count(), 3);
    assert.equal(await page.locator('#peopleDock .people-av[data-contact].is-dots-icon svg').count(), 1, 'OpenAI Dots contact renders official Dots SVG on rail');
    assert.equal(await page.locator('#peopleDock .people-unread').count(), 1, 'unread dot on the Dot');
    await settle();
    const dock = await page.locator('.rail-bottom').boundingBox();
    if (dock) await page.screenshot({ path: path.join(outDir, `rail-${theme}.png`), clip: { x: dock.x - 8, y: dock.y - 8, width: dock.width + 16, height: dock.height + 16 } });

    // Live push: a new contact appears without a reload.
    await send({ type: 'peopleChanged', summary: { unread: 3, contacts: [...contacts().map(({ id, name, kind, unread }) => ({ id, name, kind, unread })), { id: 'new-0000-dddd-4444', name: 'Ops Dot', kind: 'agent', unread: 1 }] } });
    assert.equal(await page.locator('#peopleDock .people-av[data-contact]').count(), 4);
    await send({ type: 'peopleChanged', summary: { unread: 2, contacts: contacts().map(({ id, name, kind, unread }) => ({ id, name, kind, unread })) } });

    // Agent thread from the dock.
    await page.locator(`#peopleDock [data-contact="${DOT}"]`).click();
    await page.locator('#peopleModal .pp-list').waitFor({ state: 'visible' });
    for (let i = 0; i < 4; i += 1) { await answer(); await settle(); }
    await page.locator('#peopleModal .pp-msg').first().waitFor();
    assert.equal(await page.locator('#peopleModal .pp-row[data-open] .pp-av.is-dots-icon svg').count(), 1, 'sidebar shows Dots SVG icon');
    assert.equal(await page.locator('#peopleModal .pp-head .pp-av.is-dots-icon svg').count(), 1, 'thread header shows Dots SVG icon');
    assert.equal(await page.locator('#peopleModal .pp-job-card').count(), 1, 'reverse-bridge job request card renders');
    assert.ok(await page.locator('#peopleModal [data-job-action="approve"][data-job-id="job-0001"]').isVisible(), 'job card offers Approve & Run');
    await page.locator('#peopleModal .fs-modal-sheet').screenshot({ path: path.join(outDir, `inbox-${theme}.png`) });
    await page.locator('#peopleModal .pp-msg.is-job').scrollIntoViewIfNeeded();
    await settle();
    const jobBox = await page.locator('#peopleModal .pp-msg.is-job').boundingBox();
    if (jobBox) await page.screenshot({ path: path.join(outDir, `job-card-${theme}.png`), clip: { x: Math.max(0, jobBox.x - 14), y: Math.max(0, jobBox.y - 12), width: jobBox.width + 28, height: jobBox.height + 24 } });
    assert.ok(await page.locator('[data-handle="sent-to-chat"][data-ref="m3"]').isVisible(), 'unhandled agent message offers actions');
    assert.equal(await page.locator('#peopleModal [data-msg-id="m1"] [data-receipt="read"]').count(), 1, 'read outgoing message shows double check');
    assert.equal(await page.locator('#peopleModal [data-msg-id="m4"] [data-receipt="delivered"]').count(), 1, 'delivered outgoing message shows single check');
    assert.equal(await page.locator('#peopleModal [data-msg-id="m2"] [data-receipt="read"]').count(), 1, 'read incoming message shows double check');
    assert.equal(await page.locator('#peopleModal [data-msg-id="m3"] [data-receipt="delivered"]').count(), 1, 'unread incoming message shows single check');
    assert.match(await page.locator('#peopleModal [data-msg-id="m2"] .pp-reactions').innerText(), /👍[\s\S]*Claude/);
    assert.equal(await page.locator('#peopleModal [data-react-open]').count(), 0, 'no inline emoji reaction button on messages');
    // Right-click m3 to open the 6-emoji reaction picker (same as regular chat), capture a tight crop, and react 👍.
    await page.locator('#peopleModal [data-msg-id="m3"] .pp-bubble').click({ button: 'right' });
    await page.locator('#peopleModal .pp-react-picker').waitFor({ state: 'visible' });
    const msgsBox = await page.locator('#peopleModal .pp-scroll').boundingBox();
    if (msgsBox) await page.screenshot({ path: path.join(outDir, `reactions-receipts-${theme}.png`), clip: { x: msgsBox.x, y: msgsBox.y, width: msgsBox.width, height: msgsBox.height } });
    await page.locator('#peopleModal .pp-react-picker [data-react-emoji="👍"]').click();
    await answer(); await settle();
    assert.equal(await page.locator('#peopleModal [data-msg-id="m3"] .pp-react-pill.is-mine').count(), 1, 'human reaction pill appears');
    assert.equal(await page.locator('#peopleModal [data-msg-id="m3"] [data-receipt="read"]').count(), 1, 'reacting marks message read with double check');
    await page.locator('[data-setup]').click();
    // One-click connect: the host turns Funnel on and hands back the connector URL and a pairing code.
    await page.locator('[data-pair]').click();
    await answer(); await settle();
    if (theme === 'light') {
      await page.locator('.pp-issue').waitFor();
      assert.equal(await page.locator('.pp-issue [data-url]').getAttribute('data-url'), 'https://login.tailscale.com/f/funnel?node=abc');
      await page.locator('#peopleModal .fs-modal-sheet').screenshot({ path: path.join(outDir, `agent-setup-issue-${theme}.png`) });
      await page.locator('[data-pair]').click();
      await answer(); await settle();
    }
    await page.locator('.pp-pair-code').waitFor();
    assert.equal(await page.locator('.pp-issue').count(), 0);
    assert.match(await page.locator('.pp-setup').innerText(), /K7PQ-4XZM[\s\S]*|https:\/\/box\.tail1234\.ts\.net\/mcp/);
    assert.equal((await asked('pairAgent')).at(-1).contactId, DOT);
    await page.locator('#peopleModal .fs-modal-sheet').screenshot({ path: path.join(outDir, `agent-setup-${theme}.png`) });
    // The token URL stays available for clients without OAuth, behind "Advanced".
    await page.locator('.pp-advanced summary').click();
    await page.locator('[data-token]').click();
    await answer(); await settle();
    await page.locator('.pp-token').waitFor();

    // Handle + send post the right messages.
    await page.locator('[data-setup]').click();
    assert.equal(await page.locator('.pp-token').count(), 0, 'leaving setup clears the one-time token');
    assert.equal(await page.locator('.pp-pair-code').count(), 0, 'and the pairing code');
    await page.locator('[data-handle="dismissed"][data-ref="m3"]').click();
    await answer(); await settle();
    const handled = (await asked('handle')).at(-1);
    assert.deepEqual({ contactId: handled.contactId, ref: handled.ref, choice: handled.choice }, { contactId: DOT, ref: 'm3', choice: 'dismissed' });
    await page.locator('[data-job-action="decline"][data-job-id="job-0001"]').click();
    await answer(); await settle();
    assert.equal((await asked('jobAction')).at(-1).choice, 'decline');
    assert.equal(await page.locator('#peopleModal [data-msg-id="j1"]').getAttribute('data-job-status'), 'declined');
    const ta = page.locator('.pp-compose textarea');
    // Test rich composer: attach photo + attach skill + voice dictation + Polish/reformat, then send.
    await page.locator('[data-pick-photos]').click();
    await answer(); await settle();
    assert.equal(await page.locator('.pp-compose-chips .pp-chip-img').count(), 1, 'photo chip staged in composer');
    await page.locator('[data-pick-skill]').click();
    await answer(); await settle();
    await page.locator('.pp-skill[data-skill="ponytail"]').click();
    await settle();
    assert.equal(await page.locator('.pp-compose-chips .pp-chip-skill').count(), 1, 'skill chip staged in composer');
    // Voice dictation state + waveform bar inside People composer.
    await page.locator('[data-mic]').click();
    await send({ type: 'micState', state: 'recording' });
    await send({ type: 'micVolume', level: 0.72, displayLevel: 0.72 });
    await settle();
    assert.ok(await page.locator('.pp-voice-bar.is-recording').isVisible(), 'live voice waveform bar visible in People composer');
    const compBox = await page.locator('#peopleModal .pp-compose').boundingBox();
    if (compBox) await page.screenshot({ path: path.join(outDir, `composer-voice-${theme}.png`), clip: { x: Math.max(0, compBox.x - 4), y: Math.max(0, compBox.y - 4), width: compBox.width + 8, height: compBox.height + 8 } });
    await send({ type: 'voiceResult', output: { cleanedPrompt: `Ping from ${theme} via voice` } });
    await settle();
    assert.equal(await ta.inputValue(), `Ping from ${theme} via voice`);
    // Polish / reformat inside People composer.
    await page.locator('[data-polish]').click();
    const polishReq = await page.evaluate(() => (window as any).sent.filter((m: any) => m.type === 'polishPrompt' && m.target === 'people').at(-1));
    assert.ok(polishReq, 'polishPrompt sent with target=people');
    await send({ type: 'polishResult', requestId: polishReq.requestId, target: 'people', text: `Ping from ${theme}` });
    await settle();
    assert.equal(await ta.inputValue(), `Ping from ${theme}`);
    await ta.press('Enter');
    await answer(); await settle();
    const sent = (await asked('send')).at(-1);
    assert.deepEqual({ contactId: sent.contactId, text: sent.text, skills: sent.skills }, { contactId: DOT, text: `Ping from ${theme}`, skills: ['ponytail'] });
    assert.equal(sent.attachments.length, 1);
    await page.screenshot({ path: path.join(outDir, `agent-thread-${theme}.png`) });

    // Real webview, fixed GitHub receipt. No network or CLI use.
    threads[DOT].push({
      id: 'gh-event', ts: now, type: 'task', taskId: 'gh-75bcc3e5', from: 'me', taskStatus: 'done',
      title: 'Show the current activity in compact Emote mode', prompt: 'Internal routing instructions',
      github: { id: '75bcc3e5', repository: 'Alexander-Ettl/Clanker-Controller', summary: 'Show what the agent is doing and respect reduced motion.' },
      githubStatus: { prNumber: 19, issueNumber: 18, status: 'open', headSha: '9a038e0', currentChecks: 'passed' },
      reactions: [], readBy: [], delivered: true, read: true, via: 'local'
    });
    await page.locator(`.pp-row[data-open="${JONAS}"]`).click(); await answer(); await settle();
    await page.locator(`.pp-row[data-open="${DOT}"]`).click();
    await settle(); await answer(); await settle();
    const card = page.locator('[data-msg-id="gh-event"] .pp-job-card');
    await card.waitFor({ timeout: 3500 });
    assert.doesNotMatch(await card.innerText(), /Internal routing/);
    await card.locator('[data-review-title]').click();
    const openedPR = (await asked('openUrl')).at(-1);
    assert.equal(openedPR?.url, 'https://github.com/Alexander-Ettl/Clanker-Controller/pull/19');
    for (const width of [1000, 380]) {
      await page.setViewportSize({ width, height: 760 }); await settle();
      await card.scrollIntoViewIfNeeded();
      assert.ok(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      await card.screenshot({path: path.join(outDir, 'delivery-' + width + '-' + theme + '.png')});
    }
    await page.setViewportSize({ width: 1000, height: 760 }); await settle();
    await ta.fill('For the Dot only');
    // Person thread with shares and the skill picker.
    await page.locator(`.pp-row[data-open="${JONAS}"]`).click();
    await answer(); await settle();
    await page.locator('.pp-share').first().waitFor();
    assert.equal(await ta.inputValue(), '', 'drafts stay with their recipient');
    await page.locator('[data-share-skill]').click();
    await answer(); await settle();
    await page.locator('.pp-skill').first().waitFor();
    await page.locator('#peopleModal .fs-modal-sheet').screenshot({ path: path.join(outDir, `person-${theme}.png`) });

    // Add form.
    await page.locator('.pp-list [data-add]').click();
    await page.locator('.pp-form').waitFor();
    await settle();
    await page.screenshot({ path: path.join(outDir, `add-${theme}.png`) });

    // Narrow pane: one column with a back button, nothing overflows sideways.
    await page.setViewportSize({ width: 380, height: 720 });
    await page.locator(`.pp-row[data-open="${DOT}"]`).waitFor({ state: 'hidden' }).catch(() => {});
    await page.locator('[data-cancel]').click();
    await page.locator(`.pp-row[data-open="${DOT}"]`).click();
    await answer(); await settle();
    assert.equal(await ta.inputValue(), 'For the Dot only');
    await ta.fill('');
    assert.ok(await page.locator('.pp-back').isVisible(), 'back button in one-pane mode');
    const overflow = await page.evaluate(() => { const s = document.querySelector('#peopleModal .fs-modal-body') as HTMLElement; const scroll = document.querySelector('#peopleModal .pp-scroll') as HTMLElement; return Math.max(s.scrollWidth - s.clientWidth, scroll.scrollWidth - scroll.clientWidth); });
    assert.ok(overflow <= 1, `no horizontal overflow at 380px (got ${overflow})`);
    await page.screenshot({ path: path.join(outDir, `narrow-${theme}.png`) });
    await page.locator('.pp-back').click();
    assert.ok(await page.locator(`.pp-row[data-open="${DOT}"]`).isVisible(), 'back returns to the list');

    // Close People modal and verify natural-language DOTS handoff + Jonas share bars in the main chat.
    await page.setViewportSize({ width: 1000, height: 760 });
    await page.locator('#peopleModal .fs-modal-close').click();
    await send({ type: 'contactsList', contacts: contacts() });
    const promptInput = page.locator('#promptInput');
    await promptInput.fill("Finish the parser fix and when you're done, ask DOTS about it.");
    await promptInput.dispatchEvent('input');
    await page.locator('.mention-entity-badge.is-agent-handoff').waitFor({ state: 'visible' });
    assert.match(await page.locator('.mention-strip').innerText(), /After reply → Ask Research Dot[\s\S]*Auto/);
    // Render a completed assistant reply + both post-turn bars (auto-sent to Dot + human confirmation for Jonas) for visual verification.
    await send({
      type: 'chatLoaded',
      chat: {
        id: `people-handoff-${theme}`,
        modelId: 'claude-opus-4-6',
        messages: [
          { role: 'user', text: "Finish the parser fix and when you're done, ask DOTS about it." },
          { role: 'assistant', agent: 'claude', modelLabel: 'Claude', text: 'Parser refactor is done and all tests pass on Linux and Windows.' },
        ],
      },
    });
    await settle();
    await send({
      type: 'postTurnShareOffer',
      chatId: `people-handoff-${theme}`,
      turnIndex: 0,
      recipient: 'Research Dot',
      recipientHandle: 'my-dot',
      contactId: DOT,
      contactKind: 'agent',
      contactConnected: true,
      mode: 'ask',
      sent: true,
      preview: 'Parser refactor is done and all tests pass on Linux and Windows.',
      redactedCount: 0,
      replyOnly: true,
    });
    await page.locator('.post-turn-share-bar').waitFor({ state: 'visible' });
    assert.match(await page.locator('.post-turn-share-bar').innerText(), /Sent to Research Dot ✓[\s\S]*Open thread/);
    await promptInput.fill("Finish the parser fix and when you're done, ask DOTS about it.");
    await promptInput.dispatchEvent('input');
    await page.locator('.mention-entity-badge.is-agent-handoff').waitFor({ state: 'visible' });
    await page.clock.runFor(1000);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const composerBox = await page.locator('.composer, .composer-wrap, #composer').first().boundingBox();
    const barBox = await page.locator('.post-turn-share-bar').boundingBox();
    if (composerBox && barBox) {
      const top = Math.max(0, Math.min(barBox.y, composerBox.y) - 16);
      const bottom = Math.min(760, Math.max(barBox.y + barBox.height, composerBox.y + composerBox.height) + 12);
      const left = Math.max(0, Math.min(barBox.x, composerBox.x) - 12);
      const right = Math.min(1000, Math.max(barBox.x + barBox.width, composerBox.x + composerBox.width) + 12);
      await page.screenshot({ path: path.join(outDir, `handoff-${theme}.png`), clip: { x: left, y: top, width: right - left, height: bottom - top } });
    }
    // Also verify human post-turn share bar for Jonas with working "Send via Clanker".
    await promptInput.fill('When the PR is done, send a message to Jonas Weber via ClankerController.');
    await promptInput.dispatchEvent('input');
    assert.match(await page.locator('.mention-strip').innerText(), /After reply → Share with Jonas Weber/);
    await send({
      type: 'postTurnShareOffer',
      chatId: `people-handoff-${theme}`,
      turnIndex: 0,
      recipient: 'Jonas Weber',
      recipientHandle: 'jonas',
      contactId: JONAS,
      contactKind: 'person',
      contactConnected: false,
      mode: 'send',
      sent: false,
      preview: 'PR #42 is ready for review.',
      redactedCount: 1,
      replyOnly: true,
    });
    assert.match(await page.locator('.post-turn-share-bar').innerText(), /Share reply with Jonas Weber[\s\S]*Send via Clanker/);
    await settle();
    const barBox2 = await page.locator('.post-turn-share-bar').boundingBox();
    if (composerBox && barBox2) {
      const top = Math.max(0, Math.min(barBox2.y, composerBox.y) - 16);
      const bottom = Math.min(760, Math.max(barBox2.y + barBox2.height, composerBox.y + composerBox.height) + 12);
      const left = Math.max(0, Math.min(barBox2.x, composerBox.x) - 12);
      const right = Math.min(1000, Math.max(barBox2.x + barBox2.width, composerBox.x + composerBox.width) + 12);
      await page.screenshot({ path: path.join(outDir, `handoff-jonas-${theme}.png`), clip: { x: left, y: top, width: right - left, height: bottom - top } });
    }

    // Queue-to-Dot batch handoff popover (Hybrid Option B pre-flight badge + selectable queue items).
    const queueFixture = {
      type: 'turnQueue',
      chatId: `people-handoff-${theme}`,
      paused: false,
      turns: [
        { id: 'qt-1', promptTitle: 'Improve parallel agents icon', text: 'Redesign the left-side parallel agents icon.', modelId: 'claude-opus-5-5-high', attachments: ['/tmp/shot1.png'], queued: true },
        { id: 'qt-2', promptTitle: 'Hide preview header', text: 'Remove the persistent header on most inline previews.', modelId: 'gemini-4-neon-high', attachments: ['/tmp/shot2.png'], queued: true },
      ],
    };
    await send(queueFixture);
    await settle();
    // An unconfigured Dot is still a People contact, never a batch target.
    await send({ type: 'peopleChanged', summary: { unread: 2, contacts: [
      { id: 'ops-0000-dddd-4444', name: 'Unconfigured Dot', kind: 'agent', vendor: 'openai-dots', agent: { connected: false } },
      ...contacts(),
    ] } });
    const rows = page.locator('.turn-queue-item');
    const menu = page.locator('.image-context-menu.is-queue-menu');
    const action = (name: string) => menu.locator(`[data-action="${name}"]`);
    const sentFor = (type: string) => page.evaluate(t => (window as any).sent.filter((m: any) => m.type === t), type);
    const openMenu = async (index: number) => {
      await rows.nth(index).click({ button: 'right' });
      await menu.waitFor();
    };
    assert.equal(await page.locator('.queue-dots-btn, .queue-github-plan-btn').count(), 0);
    await page.locator('.turn-queue-head').screenshot({path:path.join(outDir,'lane-'+theme+'.png')});
    await openMenu(1);
    assert.ok(await action('githubPlan').isDisabled(), 'attachments stay local');
    await action('sendToDot').click();
    const direct = (await sentFor('dotsQueuePreview')).at(-1);
    assert.equal(direct.contactId, DOT);
    assert.equal(await page.locator('#queueDotsPopover').count(), 0);
    assert.equal((await sentFor('dotsQueueDispatch')).length, 0);
    await send({ type: 'dotsQueuePreviewResult', requestId: direct.requestId, ok: true, snapshotKey: '2'.repeat(64), autoApply: true });
    const dispatch = (await sentFor('dotsQueueDispatch')).at(-1);
    assert.deepEqual(dispatch.keys, ['turn:qt-2']);
    assert.equal(dispatch.expectedSnapshot, '2'.repeat(64));
    assert.equal(dispatch.shareHandoff, undefined);
    assert.equal(dispatch.contextCard, undefined);
    await send({ type: 'dotsQueueDispatchResult', requestId: dispatch.requestId, tasks: [{ taskId: 'd1' }] });
    await openMenu(0);
    await action('selectAllPrompts').click();
    assert.equal(await page.locator('.turn-queue-item.is-selected').count(), 2);
    await openMenu(1);
    assert.equal(await action('dotOptions').count(), 0, 'no picker behind the menu');
    assert.equal(await action('sendToDot').innerText(), 'Send 2 prompts to Dot');
    await action('sendToDot').click();
    const snapshotKey = '1'.repeat(64);
    const unverified = (await sentFor('dotsQueuePreview')).at(-1);
    await send({ type: 'dotsQueuePreviewResult', requestId: unverified.requestId, ok: true, syncMode: 'clean', baseSha: '318ccf7fb27d195f' });
    assert.equal((await sentFor('dotsQueueDispatch')).length, 1, 'a preview without a snapshot key cannot be dispatched');
    await openMenu(1);
    await action('sendToDot').click();
    const prevReq = (await sentFor('dotsQueuePreview')).at(-1);
    assert.equal(prevReq.contactId, DOT, 'only the configured Dot is a target');
    await send({ type: 'dotsQueuePreviewResult', requestId: prevReq.requestId, ok: true, snapshotKey, autoApply: true });
    const dispReq = (await sentFor('dotsQueueDispatch')).at(-1);
    assert.deepEqual(dispReq.keys, ['turn:qt-1', 'turn:qt-2']);
    assert.equal(dispReq.expectedSnapshot, snapshotKey, 'dispatch is bound to the checked snapshot');
    await send({ type: 'dotsQueueDispatchResult', requestId: dispReq.requestId, ok: true, tasks: [{ sourceQueueId: 'turn:qt-1', taskId: 't1', duplicate: false }, { sourceQueueId: 'turn:qt-2', taskId: 't2', duplicate: false }] });
    await settle();

    const plainQueue = { ...queueFixture, turns: queueFixture.turns.map(turn => ({ ...turn, attachments: [] })) };
    await send(plainQueue);
    await settle();
    const prompt = rows.first().locator('.turn-queue-text');
    await prompt.focus();
    await prompt.press('Control+a');
    await openMenu(0);
    assert.equal(await action('githubPlan').innerText(), 'Create 2 GitHub PRs…');
    await action('sendToDot').hover();
    await menu.screenshot({path:path.join(outDir,`queue-menu-${theme}.png`)});
    await action('githubPlan').click();
    assert.deepEqual((await sentFor('dotsGithubPlan')).at(-1).keys, ['turn:qt-1', 'turn:qt-2']);
    await openMenu(1);
    await action('sendToDot').click();
    const multi = (await sentFor('dotsQueuePreview')).at(-1);
    await send({ type: 'dotsQueuePreviewResult', requestId: multi.requestId, ok: true, snapshotKey });
    const batch = (await sentFor('dotsQueueDispatch')).at(-1);
    assert.deepEqual(batch.keys, ['turn:qt-1', 'turn:qt-2']);
    await send({ type: 'dotsQueueDispatchResult', requestId: batch.requestId, tasks: [{ taskId: 'd2' }, { taskId: 'd3' }] });
    await openMenu(0);
    await action('selectPrompt').click();
    await openMenu(0);
    await action('githubPlan').click();
    assert.deepEqual((await sentFor('dotsGithubPlan')).at(-1).keys, ['turn:qt-1'], 'right-click outside selection targets that row alone');
    await openMenu(0);
    await action('sendToDot').click();
    const stale = (await sentFor('dotsQueuePreview')).at(-1);
    await send({ ...plainQueue, turns: plainQueue.turns.slice(1) });
    await settle();
    await send({ type: 'dotsQueuePreviewResult', requestId: stale.requestId, ok: true, snapshotKey });
    assert.equal((await sentFor('dotsQueueDispatch')).length, 3, 'a stale preview cannot retarget another prompt');

    await page.setViewportSize({ width: 380, height: 610 });
    await send(plainQueue);
    await settle();
    await openMenu(0);
    await action('sendToDot').hover();
    await menu.screenshot({path:path.join(outDir,`queue-single-${theme}.png`)});
    await page.keyboard.press('Escape');
    const other = { ...contacts()[0], id: 'dot-other', name: 'Other Dot' };
    await send({ type: 'peopleChanged', summary: { contacts: [...contacts(), other] } });
    await openMenu(0);
    assert.equal(await action('sendToDot').innerText(), 'Send to Research Dot');
    assert.equal(await action('sendToDot-1').innerText(), 'Send to Other Dot');
    await action('sendToDot-1').hover();
    await menu.screenshot({ path: path.join(outDir, `queue-multi-dot-${theme}.png`) });
    await action('sendToDot-1').click();
    const otherPreview = (await sentFor('dotsQueuePreview')).at(-1);
    assert.equal(otherPreview.contactId, other.id);
    await send({ type: 'dotsQueuePreviewResult', requestId: otherPreview.requestId, ok: true, snapshotKey });
    const otherDispatch = (await sentFor('dotsQueueDispatch')).at(-1);
    assert.equal(otherDispatch.contactId, other.id, 'the clicked Dot receives the prompt');
    await send({ type: 'dotsQueueDispatchResult', requestId: otherDispatch.requestId, tasks: [{ taskId: 'd4' }] });
    await send(plainQueue);
    await settle();
    await openMenu(0);
    await action('sendToDot-1').click();
    const dropped = (await sentFor('dotsQueuePreview')).at(-1);
    await send({ type: 'peopleChanged', summary: { contacts: contacts() } });
    await send({ type: 'dotsQueuePreviewResult', requestId: dropped.requestId, ok: true, snapshotKey });
    assert.equal((await sentFor('dotsQueueDispatch')).length, 4, 'a Dot that disconnects during the check is never retargeted');
    await page.setViewportSize({ width: 1000, height: 760 });
    await settle();

    await send({ type: 'dotsWorktreeReady', worktree: '/tmp/dots-12345678', branch: 'dots/12345678', diffBase: 'a'.repeat(40), applied: true });
    const bar = page.locator('.dots-worktree-bar').last();
    await bar.waitFor({ timeout: 5000 });
    assert.match(await bar.innerText(), /Applied locally/);
    assert.doesNotMatch(await bar.innerText(), /Merge|Apply\b/);
    await bar.click();
    const diff = await page.evaluate(() => (window as any).sent.filter((m: any) => m.type === 'gitTreeAction').at(-1));
    assert.equal(diff.diffBase, 'a'.repeat(40));
    await bar.screenshot({ path: path.join(outDir, `dot-applied-${theme}.png`) });
    await send({ type: 'chatLoaded', chat: { id: 'dot-reload', messages: [
      { role: 'user', text: 'Fix paths' },
      { role: 'assistant', agent: 'dots', text: 'Fixed.', dotsResult: { applied: false, worktree: '/tmp/dots-87654321', branch: 'dots/87654321', diffBase: 'b'.repeat(40), taskId: 'task-87654321', contactId: DOT } },
    ] } });
    await settle();
    const restored = page.locator('.dots-worktree-bar').last();
    assert.match(await restored.innerText(), /Ready to review/);
    await restored.focus(); await page.keyboard.press('Shift+F10');
    await page.getByRole('menuitem', { name: 'Apply changes' }).click();
    const apply = await page.evaluate(() => (window as any).sent.filter((m: any) => m.type === 'gitTreeAction').at(-1));
    assert.equal(apply.action, 'applyDot');
    assert.equal(apply.taskId, 'task-87654321');
    assert.deepEqual(problems, []);
    await page.close();
  }
  console.log(`people-ui: ok → ${outDir}`);
} finally {
  await browser.close();
}
