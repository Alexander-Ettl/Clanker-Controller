import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { chromium } from 'playwright';
import { startAtlasServer } from './atlas-test-server.mts';

const server = process.argv[2] ? null : await startAtlasServer();
const origin = process.argv[2] || server!.origin;
const out = process.env.ATLAS_EVIDENCE_OUT;
if (out) await fs.mkdir(out, { recursive:true });
let browser;
try {
  browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined});
  const page = await browser.newPage({viewport:{width:1280,height:810}, reducedMotion:'reduce'});
  await page.goto(origin+'/atlas/#screens/active');
  const chat = page.frameLocator('#chatFrame');
  const frame = page.locator('#chatFrame');
  await chat.locator('.todo-steps').last().waitFor();
  const desktop = await frame.boundingBox();
  const guide = await page.locator('#screenGuide').boundingBox();
  assert.ok(desktop && guide && desktop.height >= 710 && guide.x + guide.width <= desktop.x);
  if (out) await page.locator('#page-screens').screenshot({path:out+'/desktop.png'});
  const left = page.getByRole('separator',{name:'Left chat edge'});
  const right = page.getByRole('separator',{name:'Right chat edge'});
  const active = await chat.locator('body').elementHandle();
  const nativeType = await chat.locator('.todo-steps').last().evaluate(e=>getComputedStyle(e).fontSize);

  // Force the actual composer layout in the test only, during the same event that moves
  // the edge. Wall-clock timings are diagnostic, not a threshold for shared CI runners.
  const timings = await page.evaluateHandle(() => {
    const samples: Array<{width:number; ms:number; handler:number}> = [];
    const panel = document.querySelector<HTMLIFrameElement>('#chatFrame')!;
    const composer = panel.contentDocument!.querySelector<HTMLElement>('.composer')!;
    const event = 'onpointerrawupdate' in window ? 'pointerrawupdate' : 'pointermove';
    const controller = new AbortController();
    const signal = controller.signal;
    let start = 0;
    window.addEventListener(event, () => { start = performance.now(); }, {capture:true, signal});
    window.addEventListener(event, () => {
      if (!panel.closest('.resizing')) return;
      const handler = performance.now() - start;
      const width = composer.offsetWidth;
      samples.push({width, ms:performance.now()-start, handler});
    }, {signal});
    return {samples, controller};
  });
  const drag = async (edge: typeof left, dx: number, expectedWidth: number) => {
    const box = await edge.boundingBox();
    assert.ok(box);
    await edge.hover();
    await page.locator('.chat-width').waitFor();
    await page.mouse.down();
    await page.mouse.move(box.x + box.width/2 + dx, box.y + box.height/2, {steps:60});
    const live = await frame.boundingBox();
    assert.ok(live && Math.abs(live.width-expectedWidth)<=1, 'Resize before pointerup');
    assert.equal(live.height,desktop.height);
    assert.ok(Math.abs((live.x - guide.width) - (1280 - live.x - live.width))<1, 'Equal gutters');
    assert.equal(await chat.locator('body').evaluate(()=>innerWidth), Math.round(live.width));
    if (edge === right) {
      assert.equal(await chat.locator('.todo-steps').last().evaluate(e=>getComputedStyle(e).fontSize),nativeType);
      if (out) {
        const clip = {x:Math.floor(live.x)-32,y:live.y-16,width:Math.ceil(live.width)+64,height:live.height+32};
        await page.screenshot({path:out+'/resize.png',clip});
      }
    }
    await page.mouse.up();
    assert.ok(await active.evaluate(e=>e.isConnected),'Keep the same live chat');
    assert.equal(await page.locator('.panes.resizing').count(),0);
  };
  await drag(right,-170,desktop.width-340);
  await drag(left,-230,desktop.width+120);
  const samples = await timings.evaluate(({samples,controller})=>{ controller.abort(); return samples; });
  assert.ok(new Set(samples.map(s=>s.width)).size>2, 'The composer must reflow during the drag');
  for (const key of ['handler','ms'] as const) {
    const times = samples.map(s=>s[key]).sort((a,b)=>a-b);
    console.log(key==='ms'?'Pointer dispatch through composer layout':'Pointer handler',times.length,
      'samples, median / p95 / max (ms)',[.5,.95,1].map(q=>times[Math.ceil(times.length*q)-1].toFixed(2)));
  }
  await left.dblclick();
  assert.deepEqual(await frame.boundingBox(),desktop);
  await left.press('Shift+ArrowRight');
  assert.equal((await frame.boundingBox())!.width,Math.round(desktop.width)-1);
  await right.press('End');
  assert.ok((await frame.boundingBox())!.width>desktop.width);
  await right.press('Enter');
  await page.locator('#screenLede').evaluate(el=>el.textContent = el.textContent!.repeat(10));
  assert.deepEqual(await frame.boundingBox(),desktop,'Long copy must not resize the chat');
  await page.locator('#screenList [data-id="running"]').click();
  const tool = chat.locator('.msg-pending.is-tool');
  await tool.waitFor();
  const totalTime = () => tool.locator('.pending-total-time').evaluate(e=>getComputedStyle(e).display);
  assert.notEqual(await totalTime(),'none');
  await left.press('Home');
  assert.equal((await frame.boundingBox())!.width,320);
  assert.equal(await totalTime(),'none','Native narrow tool layout must still apply');
  await page.locator('#screenList [data-id="composer"]').click();
  await chat.locator('body[data-atlas-ready=composer] .msg-user').first().waitFor();
  assert.equal((await frame.boundingBox())!.width,320,'Keep chosen width across screens');
  const original = await chat.locator('body').elementHandle();
  await page.setViewportSize({width:390,height:844});
  const toggle = page.locator('#screenToggle');
  await toggle.click();
  await page.keyboard.press('Escape');
  assert.ok(await original.evaluate(e=>e.isConnected),'Resizing and opening the menu keep the same session');
  assert.equal(await chat.locator('.msg-user').first().evaluate(e=>getComputedStyle(e).fontSize),'16px');
  await toggle.click();
  await page.locator('[data-page="style"]').click();
  await page.locator('#componentMap').waitFor();
  await page.locator('[data-page="screens"]').click();
  await toggle.waitFor();
  await page.close();

  const phone = await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true, reducedMotion:'reduce'});
  await phone.goto(origin+'/atlas/#screens/active');
  const preview = phone.frameLocator('#chatFrame');
  await preview.locator('.todo-steps').last().waitFor();
  const open = phone.getByRole('button',{name:'Open Atlas menu'});
  const close = phone.getByRole('button',{name:'Close Atlas menu'});
  for (const [width,height] of [[390,844],[320,568],[844,390]]) {
    await phone.setViewportSize({width,height});
    await open.waitFor();
    assert.equal(await phone.locator('.chat-edge:visible, .chat-width:visible').count(),0);
    assert.deepEqual(await phone.locator('#chatFrame').boundingBox(),{x:0,y:44,width,height:height-44});
    assert.ok(await phone.evaluate(()=>document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight));
    if (out && width===390) {
      await phone.waitForTimeout(500);
      await phone.screenshot({path:out+'/mobile.png'});
    }
    await open.tap();
    assert.ok(await phone.locator('#screenMenu').evaluate(e=>e.scrollWidth<=e.clientWidth));
    const wiki = await phone.getByRole('link',{name:'Wiki',exact:true}).boundingBox();
    const button = await close.boundingBox();
    assert.ok(wiki && button && wiki.x + wiki.width <= button.x);
    if (out && width===390) await phone.screenshot({path:out+'/menu.png'});
    await close.tap();
  }
  await phone.setViewportSize({width:390,height:844});
  await open.tap();
  await phone.locator('[data-theme=paper]').tap();
  await preview.locator('body.vscode-light').waitFor();
  await phone.locator('#screenList [data-id="composer"]').tap();
  await preview.locator('body[data-atlas-ready=composer] .msg-user').first().waitFor();
  await phone.locator('#screenMenu').waitFor({state:'hidden'});
  if (out) {
    await phone.waitForTimeout(400);
    await phone.screenshot({path:out+'/mobile-light.png'});
  }
  await open.tap();
  await phone.setViewportSize({width:1280,height:810});
  await phone.locator('#screenMenu').waitFor({state:'hidden'});
  await phone.locator('#screenTitle').waitFor();
  assert.deepEqual(await phone.locator('#chatFrame').boundingBox(),desktop);
  console.log('Atlas screen layout passed desktop, mobile, landscape, navigation, theme and live resize checks.');
} finally { await browser?.close(); server?.close(); }
