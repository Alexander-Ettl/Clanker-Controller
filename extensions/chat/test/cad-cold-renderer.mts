import fs from 'node:fs/promises';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { unwatchFile } from 'node:fs';
import { chromium } from 'playwright';
import { openChat, origin, media } from './ui-tester/boot.mts';

const require = createRequire(import.meta.url);
const { externalWebviewOutDir } = require('../lib/webview-assets.ts');
const [surface, fileArg, variantDir, attempt, ccsDir] = process.argv.slice(2);
const file = path.resolve(fileArg);
const name = path.basename(file);
const bytes = (await fs.stat(file)).size;
const size = (n: number) => +(n.toFixed(2));
const sha = (s: Buffer) => createHash('sha256').update(s).digest('hex');
const appPath = process.env.CLANKER_TEST_CHROME;
if (!['chat','stage'].includes(surface)) throw Error('surface must be Chat or Stage');
const vendor = variantDir ? path.resolve(variantDir) : path.join(media,'vendor/occt');
const repoStock = path.join(media,'vendor/occt');
const fastOcct = variantDir ? { jsSha256: sha(readFileSync(path.join(vendor,'occt-import-js.js'))), wasmSha256: sha(readFileSync(path.join(vendor,'occt-import-js.wasm'))) } : null;
const fastMod = require('../lib/cad-fast-occt.ts');
fastMod.readFastOcctManifest = () => fastOcct; // Supply the package's known bytes to the real host HTML without modifying the checkout.
const { renderCadStageHtml } = require('../lib/stage-manager.ts');
const badFast = process.env.CLANKER_TEST_CORRUPT_FAST === '1';
const replyPath = origin+'/vendor/occt/occt-import-js.wasm';
const fileUri = origin+'/cad-fixture/'+encodeURIComponent(name);
const model={name,filePath:file,uri:fileUri,size:bytes,ext:path.extname(file).slice(1)};
const { GLIBC_TUNABLES }=process.env;
const browser = await chromium.launch({
  ...(appPath ? { executablePath: appPath } : {}),
  args: ['--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage','--enable-webgl'],
  env: { ...process.env, ...(GLIBC_TUNABLES ? {GLIBC_TUNABLES}: {}) }
});
const css = (name:string) => name.endsWith('.css') ? 'text/css' : name.endsWith('.js') ? 'text/javascript' : 'application/octet-stream';
let host: any, samples=0, peakBrowserRssKiB=0;
const readRss = (ids: number[]) => {
  let total=0;
  for (const id of ids) {
    try { total+=Number(/^VmRSS:\s*(\d+)/m.exec(readFileSync('/proc/'+id+'/status','utf8'))?.[1]??0); } catch {}
  }
  peakBrowserRssKiB=Math.max(peakBrowserRssKiB,total); samples++;
};
const browserCdp=await browser.newBrowserCDPSession();
let rssBusy=false;
const rssTimer=setInterval(async ()=>{
 if (rssBusy) return;
 rssBusy=true;
 try { const r=await browserCdp.send('SystemInfo.getProcessInfo'); readRss(r.processInfo.map(x=>x.id)); } catch {}
 finally {rssBusy=false;}
}, 100);
async function install(page: any) {
 const packets: any[]=[];
 const assets: string[]=[];
 await page.exposeFunction('cadBenchPost', async (msg: any)=>{
  const reply=(value: any)=>page.evaluate((data: any)=>window.dispatchEvent(new MessageEvent('message',{data})),value);
  if(msg.type==='ensureVendorAsset'&&msg.asset==='occt') return reply({type:'vendorAssetReady',requestId:msg.requestId,asset:msg.asset,ok:true,uri:replyPath});
  if(msg.type==='cadSceneCacheGet') {packets.push({type:msg.type,key:msg.key});return reply({type:'cadSceneCacheResult',requestId:msg.requestId,key:msg.key,uri:null});}
  if(msg.type==='previewFile'&&surface==='chat') return host.previewFile(msg.path,msg.requestId,false,false,msg.fallbackPaths,msg.imageSize);
 });
 const captures: { key: string, hash: string, bytes: number }[]=[];
 await page.route(origin+'/cad-fixture/**',(r: any)=>r.fulfill({ path:file,contentType:'application/octet-stream' }));
 await page.route(origin+'/cad-bench-ccs/**',async (r: any)=>{
  const data=r.request().postDataBuffer(); if(!data) throw Error('No CCS body');
  const key=r.request().url().split('/').pop()!;
  captures.push({key,hash:sha(data),bytes:data.length});
  if(ccsDir){ await fs.mkdir(ccsDir,{recursive:true});await fs.writeFile(path.join(ccsDir,surface+'-'+name+'-'+path.basename(vendor)+'-'+attempt+'.ccs'),data); }
  return r.fulfill({status:204});
 });
 await page.route(origin+'/vendor/occt*/occt-import-js.*',(r: any)=>{
   const url=new URL(r.request().url()).pathname;
   const a=url.split('.').at(-1)!;
   const fast=url.includes('/occt-fast/');
   assets.push(fast ? 'fast-'+a : 'stock-'+a);
   if (fast && badFast && a==='wasm') return r.fulfill({body:'deliberately invalid fixture bytes'});
   return r.fulfill({path:path.join(fast ? vendor : repoStock,'occt-import-js.'+a),contentType:a==='js'?'text/javascript':'application/wasm'});
 });
 function attachObservers() {
  const w=window as any;
  w.CLANKER_CAD_FRAME_TIMING=true; w.CLANKER_FAKE_SCENE_CACHE=false;
  w._cold={first:null,visible:null,cache:[],put:null,long:[],cspErrors:[]};
  document.addEventListener('securitypolicyviolation',(ev)=>w._cold.cspErrors.push([ev.violatedDirective,ev.blockedURI]));
  document.addEventListener('clanker:cad-scene-cache',(e)=>w._cold.cache.push((e as CustomEvent).detail));
  new PerformanceObserver(list=>{for(const t of list.getEntries()) w._cold.long.push([t.startTime,t.duration]);}).observe({type:'longtask',buffered:true});
  document.addEventListener('clanker:cad-first-frame-submitted',(e)=>{
   if(w._cold.first) return;
   w._cold.first={...(e as CustomEvent).detail,at:performance.now()};
   requestAnimationFrame(()=>requestAnimationFrame(()=>{w._cold.visible=performance.now();}));
  });
  const forward=(msg: any)=>{
   if(msg.type==='cadSceneCachePut') {w._cold.put=fetch('/cad-bench-ccs/'+msg.key,{method:'POST',body:msg.bytes}).then(r=>r.status,()=>0);return;}
   if(['previewFile','ensureVendorAsset','cadSceneCacheGet'].includes(msg.type)) void w.cadBenchPost(msg);
  };
  if(w.sent) {
   const push=w.sent.push.bind(w.sent);
   w.sent.push=(...mp: any[])=>{ mp.forEach(forward); return push(...mp.filter(m=>m.type!=='cadSceneCachePut')); };
  } else w.acquireVsCodeApi=()=>({postMessage:forward});
 }
 return { packets, captures, assets, attachObservers };
}

try {
 let page: any, problems: any[]=[];
 if(surface==='chat') {
  ({page,problems}=await openChat(browser,{width:920,height:870,realTime:true}));
  const { ChatWindowHost }=require('../extension.ts');
  const emit=(data: any)=>page.evaluate((data: any)=>window.dispatchEvent(new MessageEvent('message',{data})), data);
  host = Object.assign(Object.create(ChatWindowHost.prototype),{
    deps:{workspaceDir:path.dirname(file),sessionDir:path.dirname(file)},
    panel:{webview:{postMessage:emit,asWebviewUri:()=>fileUri}}
  });
  const setup=await install(page);
  await page.evaluate(setup.attachObservers);
  const t0 = await page.evaluate(()=>performance.now());
  await emit({type:'chatLoaded',chat:{id:'cad-cold',modelId:'auto',messages:[{role:'assistant',text:'Model: ['+name+'](./'+name+')'}]}});
  await collect(page,t0,setup,problems);
 } else {
  page=await browser.newPage({viewport:{width:920,height:870}});
  page.on('pageerror',(e:any)=>problems.push({kind:'page-error',detail:e.message}));
  page.on('console',(m:any)=>{if(m.type()==='error')problems.push({kind:'console-error',detail:m.text()});});
  await page.route(origin+'/**', (r: any)=>{
   const url=new URL(r.request().url());
   if(url.pathname==='/stage') return r.fulfill({contentType:'text/html',body:renderCadStageHtml({
    cspSource:origin,styleUri:origin+'/style.css',cadParsersUri:origin+'/__webview_dist/cad-parsers.js',cadViewerUri:origin+'/__webview_dist/cad-viewer.js',mediaRootUri:origin+'/',model,fastOcct
   })});
   const isScript=url.pathname.startsWith('/__webview_dist/');
   const p=isScript?path.join(externalWebviewOutDir(),path.basename(url.pathname)):path.resolve(media,'.'+url.pathname);
   if(existsSync(p)) return r.fulfill({path:p,contentType:css(p)});
   return r.fulfill({status:404});
  });
  const setup=await install(page);
  await page.addInitScript(setup.attachObservers);
  await page.goto(origin+'/stage',{waitUntil:'domcontentloaded'});
  await collect(page,0,setup,problems);
 }
} finally {
 clearInterval(rssTimer);
 await browser.close();
 if(host){host.panelDisposed=true; for(const [f,onChange] of host.documentPreviewWatches||[]) unwatchFile(f,onChange);}
}
async function collect(page:any,t0:number,setup:any,problems:any[]) {
 await page.waitForFunction(()=>Boolean((window as any)._cold.visible),null,{timeout:160000}).catch(async (err: unknown)=>{
  console.error(JSON.stringify({surface,file:name,problems,state:await page.evaluate(()=>(window as any)._cold).catch(()=>null)}));throw err;
 });
 const frame=await page.evaluate(()=>{const b=(window as any)._cold;return {first:b.first,visible:b.visible,cache:b.cache,long:b.long,cspErrors:b.cspErrors};});
 const peakAtFrameKiB=peakBrowserRssKiB;
 await page.waitForFunction(()=>Boolean((window as any)._cold.put),null,{timeout:10000}).catch(()=>{});
 const stored=await page.evaluate(()=>((window as any)._cold.put||null));
 const report={surface,fixture:name,attempt,variant:variantDir ? path.basename(vendor):'stock',headlessVersion:browser.version(),
  bytes,submittedMs:size(frame.first.at-t0),visibleAfterTwoRafMs:size(frame.visible-t0),sceneAvailableMs:size(frame.first.sceneAvailableMs),renderer:frame.first.renderer,triangles:frame.first.triangles,
  peakAtFrameKiB,peakBrowserRssKiB,samples,stored,captures:setup.captures,lookup:setup.packets,assets:setup.assets,cache:frame.cache,cspErrors:frame.cspErrors,problems};
 console.log(JSON.stringify(report));
 if(frame.cspErrors.length || !frame.cache.some((x:any)=>x.outcome==='miss') || !setup.captures.length || !frame.first.triangles) throw Error('did not verify true cold successful full scene render');
 const expectFast=Boolean(fastOcct) && bytes>=1048576 && /\.st(?:p|ep)$/i.test(file);
 if(expectFast !== setup.assets.includes('fast-wasm')) throw Error('incorrect kernel selection');
 if((!expectFast || badFast) !== setup.assets.includes('stock-wasm')) throw Error('incorrect fallback selection');
}
