import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { chromium } from 'playwright';
import { startAtlasServer } from './atlas-test-server.mts';
import { resolveCallSigns } from '../../../scripts/atlas-callsigns.mts';

const server = process.argv[2] ? null : await startAtlasServer();
const origin = process.argv[2] || server!.origin;
let browser;
try {
  browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined});
  const page = await browser.newPage({viewport:{width:1440,height:960}, reducedMotion:'reduce'});
  const network: string[] = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (['http:', 'https:'].includes(url.protocol) && url.origin!==origin) {network.push(url.origin); return route.abort();}
    return route.continue();
  });
  await page.goto(origin+'/atlas/#style');
  const map=page.locator('#componentMap'), chooser=map.locator('select'), viewport=map.locator('.map-viewport');
  await page.locator('#principles').waitFor();
  assert.equal(await page.locator('.core-palette > div').count(),5);
  const ids = await chooser.locator('option[value^="specimen:"]').evaluateAll(es=>es.map(e=>(e as HTMLOptionElement).value.slice(9)));
  assert.ok(ids.length >= 117, 'the component catalog must be populated');
  assert.equal(new Set(ids).size,ids.length);
  const signs = await map.locator('.map-call-sign').allTextContents();
  assert.equal(signs.length,ids.length);
  assert.equal(signs[ids.indexOf('offline')],'Alpha 7');
  assert.ok(await map.locator('.map-card').evaluateAll(cards=>cards.every(c=>
    c.querySelector('p')!.getBoundingClientRect().bottom <= c.querySelector('.map-sample')!.getBoundingClientRect().top
  )), 'descriptions must clear the previews');
  assert.deepEqual(await chooser.locator('option[value^="specimen:"]').evaluateAll(es=>es.map(e=>e.textContent?.split(' · ')[0])), signs);
  const missing:string[]=[];
  // Every entry must resolve on the actual selected webview, not just match the manifest.
  for (const id of ids) {
    await chooser.selectOption('specimen:'+id);
    const slot = map.locator('[data-specimen="'+id+'"] .map-sample');
    try { await slot.locator('iframe').waitFor({state:'attached',timeout:4500}); await page.waitForFunction(
      id=>document.querySelector('[data-specimen="'+id+'"] .map-sample')?.getAttribute('data-preview')==='ready',id,{timeout:13000}); }
    catch { missing.push(id); console.error('Missing native preview:',id); }
  }
  assert.deepEqual(missing, [], 'Missing native components');
  await chooser.selectOption('specimen:quota-antigravity');
  const quota=map.locator('[data-specimen="quota-antigravity"]');
  const frame=quota.frameLocator('iframe'), card=frame.locator('.setup-card.is-upstream');
  await card.getByText('Antigravity is out of usage',{exact:true}).waitFor();
  assert.match(await card.textContent() || '', /4h\s*48m/);
  assert.equal(await card.locator('.setup-autoretry').count(),0);
  assert.equal(await quota.locator('iframe').evaluate(f=>f.inert && f.tabIndex===-1),true);
  const submitCount=await frame.locator('body').evaluate(()=> (window as any).sent.filter((m:any)=>m.type==='send'||m.type==='retryConnectionNow').length);
  await quota.locator('.map-sample').click(); // A review surface, never the Retry button.
  assert.equal(await frame.locator('body').evaluate(()=> (window as any).sent.filter((m:any)=>m.type==='send'||m.type==='retryConnectionNow').length),submitCount);
  const transform=()=>map.locator('.map-world').evaluate(e=>(e as HTMLElement).style.transform);
  const initial=await transform(); await viewport.focus(); await page.keyboard.press('ArrowRight');
  await page.waitForFunction(t=>(document.querySelector('.map-world') as HTMLElement).style.transform!==t,initial);
  await map.getByRole('button',{name:'Zoom in'}).click();
  await page.waitForFunction(()=>document.querySelector('[data-zoom]')?.textContent!=='100%');
  await map.getByRole('button',{name:'Reset view'}).click(); await chooser.selectOption('specimen:quota-antigravity');
  const out=process.env.ATLAS_EVIDENCE_OUT;
  if(out) {await fs.mkdir(out,{recursive:true}); await quota.screenshot({path:out+'/quota-dark.png'}); await page.screenshot({path:out+'/atlas-desktop-dark.png'});}
  await page.getByRole('button',{name:'Light',exact:true}).or(page.locator('[data-theme="paper"]')).first().click();
  await page.setViewportSize({width:390,height:844}); await map.getByRole('button',{name:'Reset view'}).click();
  await frame.locator('body.vscode-light').waitFor();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
  if(out) {await map.screenshot({path:out+'/atlas-390-light.png'}); await quota.screenshot({path:out+'/quota-light.png'});}
  await chooser.selectOption('cluster:icons');
  const response=await page.request.get(origin+'/atlas/icon-catalog.json');assert.ok(response.ok());
  const {entries: icons}=await response.json();
  await page.waitForFunction(count=>{
    const root=document.querySelector('[data-cluster="icons"]')?.shadowRoot;
    return root?.querySelectorAll('li').length===count;
  },icons.length);
  const iconSigns = await map.locator('[data-cluster="icons"] .call-sign').allTextContents();
  assert.deepEqual(iconSigns, icons.map((icon:{callSign:string})=>icon.callSign));
  const allSigns = [...signs,...iconSigns];
  assert.equal(new Set(allSigns).size, allSigns.length, 'every spoken reference has just one target');
  for (const sign of allSigns) assert.match(sign,/^[A-Z][a-z]+ [1-9]$/);
  const targets = new Map(allSigns.map(sign=>[sign,sign]));
  const digits = 'zero one two three four five six seven eight nine'.split(' ');
  const transcript = allSigns.map(sign=>sign.replace(/\d$/,n=>digits[Number(n)])+', make it bigger.').join(' ');
  assert.deepEqual(resolveCallSigns(transcript,targets).map(m=>m.target),allSigns);
  assert.deepEqual(resolveCallSigns('Alfa7, Echo-1, Acorn four, alpha 17, ALPHA seven',targets).map(m=>m.target),
    ['Alpha 7','Echo 1','Acorn 4',undefined,'Alpha 7']);
  assert.equal(await chooser.locator('option[value^="icons:"]').count(),new Set(icons.map((i:{group:string})=>i.group)).size);
  await viewport.scrollIntoViewIfNeeded();
  const box=await viewport.boundingBox(); assert.ok(box);
  const prev=await transform();const px=box.x+box.width/2,py=box.y+box.height/2;
  await page.mouse.move(px,py);await page.mouse.down();await page.mouse.move(px+32,py+20,{steps:3});await page.mouse.up();
  await page.waitForFunction(t=>(document.querySelector('.map-world') as HTMLElement).style.transform!==t,prev);
  // Whiteboard wheel: scrolling zooms the map around the cursor and never scrolls the page; Shift+wheel pans.
  await map.getByRole('button',{name:'Reset view'}).click(); await chooser.selectOption('cluster:recovery');
  await quota.locator('.map-sample[data-preview="ready"]').waitFor();
  const loaded=await quota.locator('iframe').elementHandle();
  const pageY=await page.evaluate(()=>scrollY), zoomBefore=await map.locator('[data-zoom]').textContent();
  await page.mouse.move(px,py); await page.mouse.wheel(0,-240);
  await page.waitForFunction(z=>document.querySelector('[data-zoom]')?.textContent!==z,zoomBefore);
  assert.equal(await page.evaluate(()=>scrollY),pageY,'the wheel zooms the map instead of scrolling the page');
  const beforePan=await transform(); await page.keyboard.down('Shift'); await page.mouse.wheel(0,60); await page.keyboard.up('Shift');
  await page.waitForFunction(t=>(document.querySelector('.map-world') as HTMLElement).style.transform!==t,beforePan);
  await page.mouse.move(px,py); await page.mouse.down(); await page.mouse.move(px-90,py,{steps:3}); await page.mouse.up();
  await page.waitForTimeout(400);
  assert.ok(await loaded.evaluate(f=>f.isConnected),'a small pan must preserve the same preview frame');
  // At this scale more than 24 cards fit on screen, even without the prefetch margin.
  await page.setViewportSize({width:1680,height:1040});
  await map.getByRole('button',{name:'Reset view'}).click();
  await viewport.hover({position:{x:30,y:30}});
  await page.mouse.wheel(0,745);
  await page.waitForFunction(()=>document.querySelector('[data-zoom]')?.textContent==='33%');
  await page.waitForFunction(()=>{
    const root=document.querySelector('#componentMap')!;
    return root.querySelectorAll('iframe').length>24 ||
      root.querySelectorAll('.map-sample[data-preview="ready"]').length===24;
  },null,{timeout:45000});
  assert.equal(await map.locator('iframe').count(),24,'zooming out must respect the preview budget');
  assert.deepEqual([...new Set(network)],[],'No external service should be contacted');
  console.log('Native Atlas map: '+ids.length+' distinct entries, themes, navigation and read-only quota fixture passed.');
} finally { await browser?.close(); server?.close(); }
