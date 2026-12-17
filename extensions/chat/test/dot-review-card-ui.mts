import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const baseline = process.env.CLANKER_DOT_CARD_BASELINE === '1';
const output = path.resolve(process.env.CLANKER_DOT_CARD_OUT || 'out/ui-review/dot-review-card');
await fs.mkdir(output, { recursive: true });
const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined });
const checks: {width: number; theme: string; state: string}[] = [];
try {
  for (const theme of ['dark', 'light']) {
    const { page, problems } = await openChat(browser, { width: 390, height: 980, sidebar: true, reducedEffects: true });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.evaluate(t => {
      document.body.classList.remove('vscode-dark', 'vscode-light');
      document.body.classList.add('vscode-' + t);
    }, theme);
    await page.clock.setSystemTime(new Date('2026-12-17T18:41:00Z'));
    const now = await page.evaluate(() => Date.now());
    const contact = { id: 'fixture-dot', name: 'Example Dot', kind: 'agent', vendor: 'openai-dots', unread: 0, agent: { connected: true } };
    const artifact = {
      id: 'a712e042-fixture', taskId: 'a712e042-fixture', type: 'task', ts: now - 60_000, from: 'me',
      title: 'Review the revised sidebar',
      prompt: 'Check the narrow layout with the attached draft.',
      taskStatus: 'done',
      taskResult: { summary: 'The header fits without clipping at 380 px.', tests: 'Keyboard focus and both themes passed in the mock.' },
      repo: { syncMode: 'clean' },
      attachments: [{ id: 'fixture-notes', name: 'Layout notes.pdf', mime: 'application/pdf', size: 128, kind: 'file' }],
      landed: {
        branch: 'fixture/sidebar-review', worktree: '/example/review', diffBase: 'example',
        changedPaths: ['media/sidebar.css'],
        overlaps: [{ branch: 'fixture/keyboard-review', paths: ['media/sidebar.css'] }],
      },
      reactions: [{ emoji: '👍', by: ['me'], mine: true }],
    };
    const longName = 'sidebar-constraints-and-truncation-verification-for-the-current-release.pdf';
    const longPath = 'extensions/chat/webview/sidebar/FocusNavigationAndNarrowViewportVerification.css';
    const longClaim = 'Requires verification before landing: FocusNavigationAndNarrowViewportVerificationUnexpectedCompletionStateForTheCurrentRelease.';
    const stress = {
      ...artifact, id: '17b2e042-fixture', taskId: '17b2e042-fixture',
      title: 'Review sidebar accessibility on narrow windows with a long title',
      taskResult: { ...artifact.taskResult, blockers: longClaim },
      attachments: [...artifact.attachments, { id: 'fixture-long', name: longName, mime:'application/pdf', size: 18342, kind:'file' }],
      landed: { ...artifact.landed, branch: 'fixture/sidebar-compact-keyboard-navigation-and-trace', overlaps: [
        { branch: 'fixture/keyboard-review', paths: [longPath, 'media/sidebar.css'] },
        { branch: 'fixture/focus-order-verification', paths: ['media/focus.ts'] },
      ] },
    };
    const applied = { ...artifact, id: '2772e042-fixture', landed: { ...artifact.landed, applied: true, overlaps: [] }, reactions: [] };
    const queued = { ...artifact, id: '3172e042-fixture', title: 'Review keyboard shortcuts', taskStatus: 'queued', taskResult: {}, landed: null, reactions: [] };
    const blocked = {
      ...queued, id: '4072e042-fixture', title: 'Review narrow layout', taskStatus: 'blocked',
      taskResult: { blockers: 'Wait for the API owner to resolve the conflict.' }, landError: 'The worktree changed after verification.',
    };
    const delivery = {
      ...queued, id: '5312e042-fixture', taskStatus: 'done', taskResult: { summary:'The PR is ready to review.' },
      github: { id:'fixture-delivery', repository:'example/layout', summary:'Review the narrow layout.' },
      githubStatus: { prNumber:12, issueNumber:7, status:'open', headSha:'a712e042', currentChecks:'passing' },
    };
    let items = [artifact, stress, applied, queued, blocked, delivery] as object[];
    const send = (data: unknown) => page.evaluate(msg => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    const replyHost = async () => {
      const queuedMessages = await page.evaluate(() => {
        const queue = (window as any).sent.filter(msg => msg.type === 'people' && !msg.fixtureAnswered);
        queue.forEach(msg => { msg.fixtureAnswered = true; });
        return queue;
      });
      for (const msg of queuedMessages) {
        const result = msg.action === 'thread' ? { thread: { items, unread: 0 } } :
          msg.action === 'load' ? { contacts: [contact], unread: 0, projects: [], bridge: { available: true, running: true } } : {};
        await send({ type:'peopleResult', action:msg.action, requestId:msg.requestId, ...result });
      }
    };
    await page.clock.runFor(250);
    await replyHost();
    await page.locator('#peopleDock [data-contact=fixture-dot]').click();
    for (let i=0; i<5; i++) { await replyHost(); await page.clock.runFor(100); }
    const card = (id: string) => page.locator('#peopleModal [data-msg-id="' + id + '"]');
    for (const width of [380,390,420,940]) {
      await page.setViewportSize({width,height:980});
      await page.clock.runFor(200);
      for (const [state,id] of Object.entries({ ready:artifact.id, stress:stress.id, blocked:blocked.id, github:delivery.id, applied:applied.id, queued:queued.id })) {
        const row = card(id);
        await row.scrollIntoViewIfNeeded();
        await page.mouse.move(1,1);
        await row.screenshot({path:path.join(output,[theme,width,state].join('-') + '.png'),animations:'disabled'});
        if (!baseline) {
          const geometry = await row.evaluate(el => {
            const base = el.getBoundingClientRect();
            const bottom = (s: string) => el.querySelector(s)?.getBoundingClientRect().bottom;
            const top = (s: string) => el.querySelector(s)?.getBoundingClientRect().top;
            const spill = [...el.querySelectorAll('.pp-job-card,.pp-task-overlap,.pp-task-atts,.pp-task-checks,.pp-task-blocker,.pp-task-source,.pp-reactions,.pp-meta')]
              .some(child => { const r = child.getBoundingClientRect(); return r.left < base.left - 1 || r.right > base.right + 1 || child.scrollWidth > child.clientWidth + 1; });
            return { spill, warnBottom:bottom('.pp-task-overlap'), filesTop:top('.pp-task-atts'), filesBottom:bottom('.pp-task-atts'),
              reactionsTop:top('.pp-reactions'), cardBottom:bottom('.pp-job-card'), receiptTop:top('.pp-meta') };
          });
          assert.equal(geometry.spill, false, state + ' should fit at ' + width + ' ' + theme);
          assert.ok(!geometry.warnBottom || !geometry.filesTop || geometry.filesTop >= geometry.warnBottom + 6, 'overlap warning and files must not touch');
          assert.ok(!geometry.reactionsTop || geometry.reactionsTop >= geometry.cardBottom! + 1, 'reactions must not overlap the card');
          assert.ok(!geometry.filesBottom || geometry.receiptTop! >= geometry.filesBottom + 8, 'receipt follows attachments');
          assert.equal(await row.locator('.pp-job-eyebrow,.pp-job-pill').count(),0);
          checks.push({width,theme,state});
        }
      }
    }
    if (!baseline) {
      await page.setViewportSize({width:390,height:980});
      const ready = card(artifact.id);
      assert.equal((await ready.locator('.pp-task-checks').innerText()).trim(), 'Checks: ' + artifact.taskResult.tests);
      const review = ready.locator('[data-review-title]');
      const menu = page.getByRole('menu', { name:'Handoff actions' });
      await review.press('Enter');
      const sent = () => page.evaluate(() => (window as any).sent);
      assert.ok((await sent()).some(m => m.type==='gitTreeAction' && m.action==='diffWorktree' && m.diffBase==='example'));
      assert.ok(!(await sent()).some(m => m.type==='gitTreeAction' && ['applyDot','merge'].includes(m.action)));
      await review.press('Shift+F10');
      await menu.getByRole('menuitem',{name:'Apply changes'}).waitFor();
      await page.keyboard.press('Escape');
      assert.ok(await review.evaluate(el => el===document.activeElement));
      await ready.locator('.pp-task-overlap').click({button:'right'});
      await menu.getByRole('menuitem',{name:'Open worktree chat'}).waitFor();
      await page.keyboard.press('Escape');
      await card(applied.id).locator('[data-review-title]').press('Shift+F10');
      await menu.getByRole('menuitem',{name:'Open changes'}).waitFor();
      assert.equal(await menu.getByRole('menuitem',{name:/Apply changes|Merge/}).count(),0);
      await page.keyboard.press('Escape');
      assert.equal(await card(queued.id).getByRole('button',{name:queued.title}).count(),0);
      await card(delivery.id).locator('[data-review-title]').click();
      assert.ok((await sent()).some(m=>m.type==='people'&&m.action==='openUrl'&&m.url==='https://github.com/example/layout/pull/12'));
      const proof = card(stress.id);
      assert.ok(await proof.getByText(longPath,{exact:true}).isVisible());
      assert.ok(await proof.getByText(longClaim,{exact:true}).isVisible());
      await proof.getByRole('button',{name:new RegExp(longName.replaceAll('.','[.]'))}).click();
      assert.ok((await sent()).some(m=>m.type==='people'&&m.action==='openAttachment'&&m.attachmentId==='fixture-long'));
      await replyHost();
      await ready.scrollIntoViewIfNeeded();
      const bounds = await review.boundingBox();
      const thread = page.locator('#peopleModal .pp-scroll');
      const scrollTop = await thread.evaluate(el => el.scrollTop);
      items = [{...artifact, landed: {...artifact.landed, applied: true}}, ...items.slice(1)];
      await send({type:'peopleChanged',summary:{contacts:[contact],threadsChanged:true}});
      for (let i=0; i<5; i++) { await replyHost(); await page.clock.runFor(100); }
      await ready.getByText('Applied locally', {exact:true}).waitFor();
      const next = await review.boundingBox();
      assert.ok(bounds && next && Math.abs(next.x - bounds.x) <= 1 && Math.abs(next.y - bounds.y) <= 1, 'primary action keeps position on state update');
      assert.ok(Math.abs((await thread.evaluate(el => el.scrollTop)) - scrollTop) <= 1, 'scroll remains stable when an existing handoff updates');
      assert.deepEqual(problems,[]);
    }
    await page.close();
  }
  if (!baseline) {
    await fs.writeFile(path.join(output,'checks.json'),JSON.stringify(checks,null,2));
    console.log('Dot review: 48 real cards; 4 widths × 2 themes × 6 states; alert/attachment separation, keyboard context menu, and fake-host routing passed.');
  }
} finally { await browser.close(); }
