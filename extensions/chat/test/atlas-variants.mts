import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { readVariants } from '../../../scripts/atlas-variants.mts';
import { startAtlasServer } from './atlas-test-server.mts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-variants-'));
const ids = ['quota-antigravity','quota-details','retry-countdown','composer-empty'];
function batch() {
  try {
    for (const id of ids) {
      const dir = path.join(tmp, id);
      fs.mkdirSync(dir);
      for (const i of [3,1,5,4,2]) {
        if (i===1) fs.writeFileSync(path.join(dir,'design-1.css'),'[data-atlas-target]{--choice:one}');
        else fs.writeFileSync(path.join(dir,'design-'+i+'.html'),'<button>'+id+' '+i+'</button>');
      }
    }
    const result = readVariants(tmp);
    assert.deepEqual(result.errors, []);
    assert.equal(result.variants.length,20);
    assert.deepEqual(result.variants.slice(0,5).map(v=>v.file),['design-1.css','design-2.html','design-3.html','design-4.html','design-5.html']);
    fs.mkdirSync(path.join(tmp,'typo'));
    for (const [file,source] of Object.entries({
      'blank.css':'', 'broken.html':'<script>location.reload()</script>', 'design-1.html':'Duplicate',
      'network.css':'@import "https://example.com/";',
    })) fs.writeFileSync(path.join(tmp,ids[0],file),source);
    const invalid = readVariants(tmp);
    assert.equal(invalid.errors.length,5);
    assert.deepEqual(invalid.variants,result.variants);
    return result;
  } finally { fs.rmSync(tmp,{recursive:true,force:true}); }
}

const catalog = batch();
const server = process.argv[2] ? null : await startAtlasServer();
const origin = process.argv[2] || server!.origin;
let browser;
try {
  browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined});
  const page = await browser.newPage({viewport:{width:1440,height:960}, reducedMotion:'reduce', hasTouch:true});
  const real = await page.request.get(origin+'/atlas/variants.json');
  const local = readVariants();
  assert.deepEqual(await real.json(),local);
  assert.deepEqual(local.errors,[]);
  // Walk the actual batch before exercising the picker with an independent, stable fixture.
  const out = process.env.ATLAS_EVIDENCE_OUT;
  if (out) fs.mkdirSync(out,{recursive:true});
  await page.goto(origin+'/atlas/#style');
  const map=page.locator('#componentMap'), select=map.locator('select');
  let active = '';
  for (const {id,file} of local.variants) {
    const card = map.locator('[data-specimen="'+id+'"]');
    if (active !== id) {
      await card.locator('.variant-bar').waitFor();
      await select.selectOption('variants:'+id);
      await card.locator('[data-preview=ready]').waitFor();
      active = id;
    }
    await card.getByLabel('Next design').click();
    await card.locator('[data-preview=ready]').waitFor();
    assert.equal(await card.locator('.variant-bar > span').getAttribute('title'),id+'/'+file);
    assert.ok(await card.locator('.map-crop:visible').evaluate(e=>e.clientHeight>0 && e.clientWidth>0),file);
    if (out) {
      await page.mouse.move(0,0);
      for (const mode of ['dark','light']) {
        await page.locator(mode==='dark' ? '[data-theme="ink"]' : '[data-theme="paper"]').click();
        await card.frameLocator('iframe:visible').locator(file.endsWith('.html') ?
          'html[data-theme='+mode+']' : 'body.vscode-'+mode).waitFor({state:'attached'});
        await page.waitForTimeout(300);
        await card.screenshot({path:path.join(out,id+'-'+file+'-'+mode+'.png')});
      }
    }
  }
  await page.locator('[data-theme="ink"]').click();
  await page.route('**/atlas/variants.json', route => route.fulfill({ json: catalog }));
  await page.reload();
  const first=map.locator('[data-specimen="quota-antigravity"]');
  const next=first.getByLabel('Next design'), star=first.getByLabel('Favorite this design');
  const ready=first.locator('[data-preview=ready]');
  await next.waitFor();
  assert.equal(await map.locator('.variant-bar:not(.variant-family)').count(),4);
  // Shared design names across one map group become one family switch; a lone member gets none.
  const family=map.locator('[data-cluster="recovery"] .variant-family');
  const compareFamily=family.getByRole('button',{name:'Hold for originals'});
  const compare=first.getByRole('button',{name:'Hold for original'});
  const second=map.locator('[data-specimen="quota-details"]');
  assert.equal(await map.locator('.variant-family').count(),1);
  assert.ok(await compareFamily.isDisabled() && await compare.isDisabled());
  await family.getByLabel('Next family design').click();
  assert.match(await family.innerText(),/Family 1 \/ 5 · design 1/);
  for (const id of ids.slice(0,3)) assert.equal(await map.locator('[data-specimen="'+id+'"] .variant-bar > span').getAttribute('title'),id+'/design-1.css');
  assert.match(await map.locator('[data-specimen="composer-empty"] .variant-bar').innerText(),/Original/);
  // Mixed selections must survive a family hold, including a CSS override and a starred HTML draft.
  await next.click();
  await star.click();
  const draft=first.locator('iframe[data-mock]');
  const original=first.locator('iframe:not([data-mock])');
  await draft.waitFor();
  const draftHandle=await draft.elementHandle();
  const secondChoice=()=>second.frameLocator('iframe').locator('[data-atlas-target]').evaluate(e=>getComputedStyle(e).getPropertyValue('--choice'));
  assert.equal(await secondChoice(),'one');
  await compareFamily.hover();
  await page.mouse.down();
  await original.waitFor();
  assert.ok(await draft.isHidden());
  assert.equal(await secondChoice(),'');
  assert.equal(await star.getAttribute('aria-pressed'),'true');
  await page.mouse.move(5,5);
  await page.mouse.up();
  assert.ok(await draft.isVisible() && await draftHandle.evaluate(e=>e.isConnected));
  assert.equal(await secondChoice(),'one');
  assert.match(await first.locator('.variant-bar').innerText(),/Variant 2 \/ 5/);
  await compare.hover();
  await page.mouse.down();
  assert.ok(await original.isVisible() && await draft.isHidden());
  assert.equal(await secondChoice(),'one');
  await page.mouse.up();
  assert.ok(await draft.isVisible() && await original.isHidden());
  await compare.focus();
  await page.keyboard.down('Space');
  assert.ok(await original.isVisible());
  await page.keyboard.up('Space');
  assert.ok(await draft.isVisible());
  await page.keyboard.down('Enter');
  await original.waitFor();
  await star.focus();
  await page.keyboard.up('Enter');
  assert.ok(await draft.isVisible(), 'leaving the control must end a keyboard comparison');
  await star.click();
  await family.getByLabel('Previous family design').click();
  assert.match(await family.innerText(),/Family · Original/);
  assert.match(await first.locator('.variant-bar').innerText(),/Original/);
  await select.selectOption('variants:quota-antigravity');
  await ready.waitFor();
  // An already mounted original is ready before the jump's scheduled transform runs.
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
  const native=await first.locator('iframe').elementHandle();
  const transform=()=>map.locator('.map-world').evaluate(e=>(e as HTMLElement).style.transform);
  const position=await transform();
  await next.click();
  const target=first.frameLocator('iframe').locator('[data-atlas-target]');
  assert.equal(await target.evaluate(e=>getComputedStyle(e).getPropertyValue('--choice')),'one');
  await page.keyboard.press('ArrowLeft');
  assert.equal(await target.evaluate(e=>getComputedStyle(e).getPropertyValue('--choice')),'');
  assert.ok(await native.evaluate(e=>e.isConnected));
  await page.keyboard.press('ArrowLeft');
  await ready.waitFor();
  const mock=first.frameLocator('iframe[data-mock]');
  assert.equal(await mock.locator('button').innerText(),'quota-antigravity 5');
  assert.equal(await draft.evaluate(f=>f instanceof HTMLIFrameElement && f.inert && f.getAttribute('sandbox')),'allow-same-origin');
  assert.equal(await transform(),position);
  await star.click();
  await next.click();
  assert.match(await first.locator('.variant-bar').innerText(),/Original/);
  await second.getByLabel('Next design').click();
  await second.getByLabel('Favorite this design').click();
  const favBtn2 = map.getByRole('button',{name:'Favorites (2)'});
  assert.equal((await favBtn2.innerText()).trim(),'2','favorites control shows star icon + count, not text label');
  await favBtn2.click();
  const summary=await map.locator('textarea').inputValue();
  assert.match(summary,/Alpha 1 .*quota-antigravity\/design-5.html/);
  assert.match(summary,/Alpha 2 .*quota-details\/design-1.css/);
  await page.context().grantPermissions(['clipboard-write','clipboard-read']);
  await map.getByText('Copy picks').click();
  await map.getByText('Copied').waitFor();
  assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),summary);
  await page.keyboard.press('Escape');
  await select.selectOption('variants:composer-empty');
  await first.locator('iframe').waitFor({state:'detached'});
  await select.selectOption('variants:quota-antigravity');
  await ready.waitFor();
  assert.match(await first.locator('.variant-bar').innerText(),/Original/);
  catalog.variants.unshift({id:ids[0],file:'added.html',source:'Another choice'});
  await page.setViewportSize({width:390,height:844});
  await page.reload();
  await map.getByRole('button',{name:'Favorites (2)'}).waitFor();
  await select.selectOption('variants:quota-antigravity');
  await ready.waitFor();
  assert.match(await first.locator('.variant-bar').innerText(),/Variant 6 \/ 6/);
  assert.equal(await star.getAttribute('aria-pressed'),'true');
  await page.keyboard.press('t');
  await mock.locator('html[data-theme=light]').waitFor({state:'attached'});
  await compare.tap();
  assert.ok(await draft.isVisible() && await original.isHidden());
  await first.getByLabel('Previous design').tap();
  assert.equal(await mock.locator('button').innerText(),'quota-antigravity 4');
  await star.tap();
  await star.tap();
  await map.getByRole('button',{name:'Favorites (1)'}).waitFor();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
  console.log('Atlas variants passed · 4 × 5 designs, card and family comparison, CSS reset, wrap, favorites, remount, reload, theme and touch.');
} finally { await browser?.close(); server?.close(); }
