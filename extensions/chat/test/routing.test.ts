'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const {Router,config,redact,continuity,GROQ_MODEL}=require('../lib/routing.ts');const {FOCUS}=require('../lib/model-benchmarks.ts');
const fast={id:'fast',agent:'codex',effort:'low',context:10000,vision:true,complexity:.25};
const deep={id:'deep',agent:'codex',effort:'high',context:20000,vision:true,complexity:.85};
const other={id:'other',agent:'claude',context:40000,vision:false,complexity:.5};
const models=[fast,deep,other];
function make(settings={},fetchImpl) {const logs=[],calls=[];let usage={};const secrets={get:async k=>k==='routingCloudflareAccount'?'a'.repeat(32):'test-secret-value'};const router=new Router({getConfig:()=>({router_mode:'auto',...settings}),secrets,store:{get:()=>usage,set:u=>usage=u},fetchImpl:async(url,req)=>{calls.push({url,body:JSON.parse(req.body)});return fetchImpl?fetchImpl(url,req):cf('backend');},log:r=>logs.push(r)});return {router,logs,calls};}
// Clef classifies the work; the router picks the model. `focus` is one of the FOCUS ids, complexity a 0..3 score.
const cf=(focus='backend',confidence=.9,complexity=2.55)=>({ok:true,status:200,json:async()=>({result:{answers:{focus:{choice:focus,confidence,probabilities:{[focus]:confidence,general:1-confidence}},complexity:{score:complexity},needs_vision:{noul:0},needs_long_context:{noul:0},continuation:{noul:1}}}})});
const groq=()=>({ok:true,status:200,json:async()=>({choices:[{message:{content:JSON.stringify({pick:'fast',confidence:.9,complexity:.2,needs_vision:false,needs_long_context:false,continuation:true})}}]})});

test('feedback task purposes guide low-confidence fallback without treating screenshots as visual design',async()=>{
  const personal=[{...deep,id:'gpt-6.1-sol-medium',tasks:['backend']}, {...other,id:'claude-sonnet-5-5-high',vision:true,tasks:['visual']}, {...other,id:'claude-opus-5-5-medium',vision:true,tasks:['build']}, {...fast,id:'gemini-3.8-flash-high',agent:'gemini',tasks:['information']}];
  for(const [prompt,expected] of [['Debug why my selected model was not used','gpt-6.1-sol-medium'],['Implement phase 2 with supergroup forum topics in the backend','gpt-6.1-sol-medium'],['Make the layout more beautiful','claude-sonnet-5-5-high'],['Build a new app from scratch','claude-opus-5-5-medium'],['Search documentation and organize a plan','gemini-3.8-flash-high']]) {
    const {router}=make();router.call=async()=>({pick:personal[1].id,confidence:.2,complexity:.5,needs_vision:false,needs_long_context:false,continuation:true});router.image=async()=>'JPEG';
    const r=await router.route({prompt,screenshot:true},personal);
    assert.equal(r.pick,expected);assert.equal(r.confidence,.2);assert.equal(r.used_default,true);
  }
});
test('eligibility diagnostics explain quotas and manual-only models',async()=>{
  const {router}=make({tiers:['deterministic'],models:{deep:{auto_enabled:false}}});
  const r=await router.route({prompt:'Task'},models,{claude:{remaining:0}});
  assert.deepEqual(r.eligible_models,['fast']);assert.equal(r.excluded_models.deep,'manual only');assert.equal(r.excluded_models.other,'quota exhausted');
});
test('Visor routing inspects actual quoted requests instead of review boilerplate',async()=>{
  const {router,calls}=make();
  await router.route({prompt:'Visor client review: site review. Match the local project before editing.\n<client-comment>Make the heading and icons beautiful</client-comment>\nOwner instruction: Apply the visual changes'},models);
  assert.match(calls[0].body.state.latest_request,/heading and icons/);assert.doesNotMatch(calls[0].body.state.latest_request,/Match the local project/);assert.equal('task_hint' in calls[0].body.state,false);
});
test('Clef only classifies the work: no model names, benchmarks, quotas, provider shares or project path',async()=>{
  const {router,calls}=make();router.recordDestination('codex');
  await router.route({prompt:'Debug selected model',project:'/home/me/secret-project',project_name:'Editor',previous:fast},models,{codex:{remaining:50}});
  const {state,questions}=calls[0].body;
  assert.deepEqual(Object.keys(questions),['focus','complexity','needs_vision','needs_long_context','continuation']);
  assert.deepEqual(Object.keys(questions.focus.criteria),Object.keys(FOCUS));
  assert.match(questions.focus.instructions,/not model names mentioned/);
  for(const key of ['benchmarks','quota','previous_model','project','provider_usage','task_profiles'])assert.equal(key in state,false,key);
  assert.doesNotMatch(JSON.stringify(calls[0].body),/\b(?:fast|deep|other)\b|secret-project/);
});
test('provider balance only changes an accepted proposal among close probability options',async()=>{
  const {router}=make();router.recordDestination('codex');
  const decision={pick:'fast',confidence:.9,complexity:.5,needs_vision:false,needs_long_context:false,continuation:true};
  router.call=async()=>({...decision,probabilities:{fast:.52,other:.48}});
  const close=await router.route({prompt:'Task'},models);assert.equal(close.pick,'other');assert.equal(close.semantic_pick,'fast');
  router.call=async()=>({...decision,probabilities:{fast:.9,other:.1}});
  assert.equal((await router.route({prompt:'Task'},models)).pick,'fast');
});

test('screenshot failures retain useful diagnostics without leaking provider messages',async()=>{
  for(const [error,reason] of [
    [Object.assign(new Error('This operation was aborted'),{name:'AbortError'}),'request timed out'],
    [new Error('503: token=test-secret-value'),'provider HTTP 503'],
    [new SyntaxError('bad provider content test-secret-value'),'invalid provider JSON'],
    [new Error('fetch failed'),'network request failed'],
  ]){
    const {router,logs}=make({tiers:['cloudflare','deterministic']},async()=>{throw error;});
    router.image=async()=>'smallJPEG';
    const result=await router.route({prompt:'Inspect image',screenshot:true},models);
    assert.equal(result.attempts[0].reason,reason);
    assert.ok(!JSON.stringify(logs).includes('test-secret-value'));
  }
  const {router}=make({tiers:['cloudflare','deterministic']});
  router.image=async()=>null;
  assert.equal((await router.route({prompt:'Inspect image',screenshot:true},models)).attempts[0].reason,'Screenshot copy unavailable');
});

test('model overrides preserve editable descriptions and assignments without injecting IDs',()=>{
  const c=config({models:{arbitrary:{description:'My new model',vision:true,tasks:['visual'],avoid_tasks:['backend']}}});
  assert.deepEqual(Object.keys(c.models),['arbitrary']);assert.equal(c.models.arbitrary.description,'My new model');assert.deepEqual(c.models.arbitrary.tasks,['visual']);
  assert.throws(()=>config({models:{arbitrary:{tasks:['missing']}}}),/Unknown task/);
});

test('balanced local routing distributes equal-fit tasks by provider rather than model count', async () => {
  const {router}=make({tiers:['deterministic']});
  const equal=[{...fast,id:'codex',agent:'codex'},{...fast,id:'claude-1',agent:'claude'},{...fast,id:'claude-2',agent:'claude'},{...fast,id:'gemini',agent:'gemini'}];
  for(let i=0;i<30;i++) {
    const result=await router.route({prompt:'Simple edit'},equal);
    router.recordDestination(equal.find(m=>m.id===result.pick).agent);
  }
  assert.deepEqual(router.usage().destination_turns,{codex:10,claude:10,gemini:10});
});

test('balance respects manual choices, exhausted quotas, explicit defaults and disabling the preference', async () => {
  const equal=[{...fast,id:'codex',agent:'codex'},{...fast,id:'claude',agent:'claude'}];
  const {router}=make({tiers:['deterministic']});
  for(let i=0;i<5;i++) router.recordDestination('codex');
  assert.equal((await router.route({prompt:'Simple edit'},equal)).pick,'claude');
  assert.equal((await router.route({prompt:'Simple edit',manual_pick:'codex'},equal)).pick,'codex');
  assert.equal((await router.route({prompt:'Simple edit'},equal,{claude:{remaining:0}})).pick,'codex');
  const disabled=make({tiers:['deterministic'],balance_providers:false}).router;
  disabled.recordDestination('codex');
  assert.equal((await disabled.route({prompt:'Simple edit'},equal)).pick,'codex');
  const configured=make({default_model:'fast'},async()=>cf('backend',.2)).router;
  configured.recordDestination('codex');
  assert.equal((await configured.route({prompt:'Investigate'},models)).pick,'fast');
  assert.throws(()=>config({balance_providers:'yes'}),/Invalid balance_providers/);
});

test('Clef never sees provider shares, and decisions and benchmarks never increment task counters', async () => {
  const {router,calls}=make();
  router.recordDestination('codex');router.recordDestination('codex');router.recordDestination('claude');
  await router.route({prompt:'Debug',benchmark:true},models);
  assert.equal(calls[0].body.state.provider_usage,undefined);
  assert.deepEqual(router.usage().destination_turns,{codex:2,claude:1});
  assert.equal((await router.route({prompt:'Debug'},models)).pick,'deep','an accepted classification picks the model');
  assert.deepEqual(router.usage().destination_turns,{codex:2,claude:1});
});

test('provider dispatch counts persist across instances and reset at the UTC day boundary', () => {
  let stored={},time=Date.parse('2026-10-04T12:00:00Z');
  const options={now:()=>time,store:{get:()=>stored,set:u=>stored=u}};
  new Router(options).recordDestination('claude');
  const next=new Router(options);
  assert.equal(next.usage().destination_turns.claude,1);
  time+=86400000;
  assert.deepEqual(next.usage().destination_turns,{});
});

test('Sol High is excluded from Auto but remains available for manual selection',async()=>{
  const high={id:'gpt-6.1-sol-high',model:'gpt-6.1-sol',agent:'codex',effort:'high',vision:true};
  const medium={...high,id:'gpt-6.1-sol-medium',effort:'medium'};
  const {router}=make({tiers:['deterministic'],models:{[high.id]:{auto_enabled:false}}});
  assert.equal((await router.route({prompt:'Debug backend'},[medium,high])).pick,medium.id);
  assert.equal((await router.route({prompt:'Debug backend',manual_pick:high.id},[medium,high])).pick,high.id);
  const enabled=make({tiers:['deterministic'],models:{[high.id]:{auto_enabled:true}}}).router;
  assert.equal((await enabled.route({prompt:'Debug backend'},[high])).pick,high.id);
});

test('routing preserves the latest request and redacts recent work',async()=>{
  const {router,calls}=make();
  await router.route({prompt:'old context '.repeat(900)+'LATEST REQUEST: inspect keyboard focus',project:'p',project_name:'Editor',stack:'React, TypeScript',language:'English',recent_work:[{role:'assistant',text:'token=test-secret-value worked on focus'}],previous:fast},models);
  const state=calls[0].body.state;
  assert.ok(state.latest_request.endsWith('LATEST REQUEST: inspect keyboard focus'));assert.ok(state.latest_request.length<=6000);
  assert.equal(state.stack,'React, TypeScript');assert.equal(state.project_name,'Editor');assert.equal(state.previous_model,undefined);
  assert.ok(!JSON.stringify(state).includes('test-secret-value'));
});

test('an unclear category falls back to the keyword focus, keeps Clef\'s difficulty and honours the default model',async()=>{
  const {router}=make({default_model:'fast'},async()=>cf('backend',.2));
  const r=await router.route({prompt:'Investigate'},models);
  assert.equal(r.pick,'fast');assert.equal(r.semantic_pick,'deep');assert.equal(r.used_default,true);
  assert.equal(r.focus_source,'keywords');assert.equal(r.initial_decision.focus,'backend');assert.equal(r.initial_decision.confidence,.2);
});

test('Clef and Groq receive a separate current request and redacted prior-task background', async () => {
  const prompt = 'Restyle the existing page. Keep backend behavior unchanged.';
  for (const primary of ['cloudflare', 'groq']) {
    const { router, calls } = make({ primary }, async () => primary === 'cloudflare' ? cf() : groq());
    await router.route({ prompt, recent_work: [{ role: 'user', text: 'Earlier: debug the security architecture token=test-secret-value' }] }, models);
    const state = primary === 'cloudflare' ? calls[0].body.state : JSON.parse(calls[0].body.messages[1].content).state;
    assert.equal(state.latest_request, prompt);
    assert.ok(!Object.hasOwn(state, 'prompt'));
    assert.match(state.recent_work[0].text, /Earlier: debug the security architecture/);
    assert.ok(!JSON.stringify(calls).includes('test-secret-value'));
  }
  assert.equal(config().confidence, .4);
});

test('a quoted answer is context for Clef and Groq, not the request the keyword hint reads', async () => {
  const prompt = '> [Claude Opus 5.5 High](#reply-43-3)\n> Fixed: the backend server bug, debug logs are clean.\n\nmake the settings header more beautiful';
  for (const primary of ['cloudflare', 'groq']) {
    const { router, calls } = make({ primary }, async () => primary === 'cloudflare' ? cf() : groq());
    await router.route({ prompt }, models);
    const state = primary === 'cloudflare' ? calls[0].body.state : JSON.parse(calls[0].body.messages[1].content).state;
    assert.equal(state.latest_request, 'make the settings header more beautiful');
    assert.match(state.quoted_reply, /^\[Claude Opus 5\.5 High\][^\n]*\nFixed: the backend server bug/);
    if (primary === 'groq') assert.equal(state.task_hint, 'visual');
  }
  // Nothing of the user's own: the quote is the request.
  const { router, calls } = make();
  await router.route({ prompt: '> debug the server' }, models);
  assert.equal(calls[0].body.state.latest_request, '> debug the server');
  assert.ok(!Object.hasOwn(calls[0].body.state, 'quoted_reply'));
});

test('GIF and WebP count as images; the routing copy reads them through ffmpeg', async t => {
  const { routedImages, imageCopy } = require('../lib/routing-runtime.ts');
  assert.deepEqual(routedImages(['a.PNG', 'b.jpeg', 'c.webp', 'd.gif', 'e.pdf', 'f.svg']), ['a.PNG', 'b.jpeg', 'c.webp', 'd.gif']);
  if (process.platform === 'win32') return; // Windows converts PNG/JPEG/GIF with System.Drawing (routing-image.test.js)
  const { execFileSync } = require('node:child_process'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); } catch { t.skip('ffmpeg missing'); return; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'routing-image-types-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const ext of ['gif', 'webp']) {
    const file = path.join(dir, `shot.${ext}`);
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x200:rate=1', '-frames:v', '1', file]);
    const copy = await imageCopy({ attachments: [path.join(dir, 'notes.pdf'), file] }, { image_width: 1024, image_bytes: 190000 });
    assert.ok(copy, `${ext} copy`);
    assert.equal(Buffer.from(copy, 'base64').readUInt16BE(0), 0xffd8, `${ext} becomes a JPEG`);
  }
});

test('calibrated gate accepts 40 percent and retains fallback below it without changing reported confidence',async()=>{
  for(const [confidence,accepted] of [[.4,true],[.3999,false]]) {
    const {router,calls}=make({},async()=>cf('backend',confidence));
    const result=await router.route({prompt:'Task'},models);
    assert.equal(result.used_default,!accepted);assert.equal(result.confidence,confidence);
    assert.equal(calls.length,accepted?1:2);
  }
});
test('first Clef response remains observable when retry changes the classification',async()=>{
  let count=0;const {router}=make({},async()=>++count===1?cf('writing',.2,.75):cf('backend',.6));
  const r=await router.route({prompt:'Task'},models);
  assert.equal(r.initial_decision.focus,'writing');assert.equal(r.initial_decision.confidence,.2);
  assert.equal(r.benchmark_focus,'backend');assert.equal(r.focus_source,'clef');assert.equal(r.semantic_pick,'deep');assert.equal(r.confidence,.6);assert.equal(r.retries,1);
});
test('runtime migrates the old default once, preserving custom and subsequent thresholds',()=>{
  const {runtime}=require('../lib/routing-runtime.ts');
  for(const [saved,calibrated,expected] of [[.65,false,.4],[.55,false,.55],[.65,true,.65]]) {
    const values={routingConfig:{confidence:saved},routingConfidenceCalibrated:calibrated};
    const context={globalState:{get:(key,fallback)=>values[key]??fallback,update:(key,value)=>{values[key]=value;return Promise.resolve();}},secrets:{get:async()=>''}};
    const fs=require('node:fs'),os=require('node:os'),path=require('node:path');const dir=fs.mkdtempSync(path.join(os.tmpdir(),'routing-runtime-'));
    try{assert.equal(runtime(context,()=>[],dir).getConfig().confidence,expected);}finally{fs.rmSync(dir,{recursive:true,force:true});}
  }
});

test('runtime exposes prepareSummary and compactSource', () => {
  const { runtime, compactSource } = require('../lib/routing-runtime.ts');
  const values = { routingConfig: { confidence: .4 } };
  const context = { globalState: { get: (key, fallback) => values[key] ?? fallback, update: (key, value) => { values[key] = value; return Promise.resolve(); } }, secrets: { get: async () => '' } };
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'routing-runtime-'));
  try {
    const rt = runtime(context, () => [], dir);
    assert.equal(typeof rt.prepareSummary, 'function');
    assert.equal(typeof compactSource, 'function');
    const chat = { messages: [{ role: 'user', text: 'Hello' }, { role: 'assistant', text: 'World' }] };
    assert.match(compactSource(chat), /Hello/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('real runtime saves, resets and reloads routing settings', async t => {
  const { runtime } = require('../lib/routing-runtime.ts');
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'routing-runtime-reset-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const values = {};
  const context = { globalState: {
    get: (key, fallback) => values[key] ?? fallback,
    update: async (key, value) => { values[key] = value; },
  }, secrets: { get: async () => '' } };
  const rt = runtime(context, () => [], dir);
  await rt.handle({ type: 'routingSave', config: { ...rt.getConfig(), confidence: .2 } });
  assert.equal(rt.getConfig().confidence, .2);
  await rt.handle({ type: 'routingReset' });
  assert.equal(rt.getConfig().confidence, config({}).confidence);
  assert.equal(runtime(context, () => [], dir).getConfig().confidence, config({}).confidence);
  assert.equal((await rt.snapshot()).configError, '');
});

test('Clef reserves token-based Neurons and reconciles reported input usage',async()=>{
  const {router}=make({},async()=>{const response=cf();const read=response.json;response.json=async()=>{const data=await read();data.result.usage={input_tokens:1000};return data;};return response;});
  await router.route({prompt:'Debug'},models);
  assert.ok(Math.abs(router.usage().neurons-3.455)<.001);
});

test('ten screenshot decisions fit the daily budget without flat image fees',async()=>{
  const {router,calls}=make();router.image=async()=>'copy';
  for(let i=0;i<10;i++)assert.equal((await router.route({prompt:'Inspect',screenshot:true},models)).tier,'cloudflare');
  assert.equal(calls.length,10);assert.ok(router.usage().neurons<2000);
});

test('free-tier ceilings migrate old Groq settings and reject larger budgets',()=>{
  for(const groq_tpm of [8001,12000,18000]) assert.equal(config({groq_tpm}).groq_tpm,8000);
  assert.equal(config({groq_tpm:4000}).groq_tpm,4000);
  for(const settings of [{groq_tpm:18001},{groq_tpm:Infinity},{cloudflare_neurons:10001},{groq_tpd:200001}]) assert.throws(()=>config(settings),/Invalid/);
});

test('Clef uses current rates, preserves spent budget and refuses calls above the remaining allowance',async()=>{
  const {router,calls}=make({},async()=>({ok:true,status:200,json:async()=>({result:{answers:{},usage:{input_tokens:1000}}})}));
  router.usage().neurons=9000;
  await router.callTier('cloudflare',{state:'Backend task',questions:{}},true);
  assert.ok(Math.abs(router.usage().neurons-9021.818)<.001);
  const before=router.usage().neurons;
  await router.callTier('cloudflare',{state:'Frontend task',questions:{}});
  assert.ok(Math.abs(router.usage().neurons-before-3.455)<.001);
  router.usage().neurons=9999;
  await assert.rejects(router.callTier('cloudflare',{state:'x'.repeat(3000),questions:{}}),/budget exhausted/);
  assert.equal(calls.length,2,'no request is sent after budget exhaustion');
});

const decision=JSON.stringify({pick:'fast',confidence:.9,complexity:.2,needs_vision:false,needs_long_context:false,continuation:true});
const cfChat=(content=decision,usage={prompt_tokens:100,completion_tokens:50})=>({ok:true,status:200,json:async()=>({choices:[{message:{content}}],usage})});
const isChat=url=>url.includes('/ai/v1/chat/completions');
test('past the spill share Groq work goes to Cloudflare GPT OSS 120B, paid in Neurons rather than Groq tokens',async()=>{
  const fenced=['```json',decision,'```'].join(String.fromCharCode(10));
  const {router,calls}=make({primary:'groq',tiers:['groq','deterministic'],groq_tpd:10000,groq_spill:.8},async url=>isChat(url)?cfChat(fenced):groq());
  router.usage().groq_tokens=7000;
  assert.equal(router.groqNearLimit(),false);
  assert.equal((await router.route({prompt:'Rename'},models)).tier,'groq');
  assert.match(calls[0].url,/api\.groq\.com/);
  router.usage().groq_tokens=8500;
  assert.equal(router.groqNearLimit(),true);
  const before=router.usage().groq_requests;
  const r=await router.route({prompt:'Rename'},models);
  assert.equal(r.pick,'fast');assert.equal(r.tier,'groq');
  assert.equal(calls[1].url,'https://api.cloudflare.com/client/v4/accounts/'+'a'.repeat(32)+'/ai/v1/chat/completions');
  assert.equal(calls[1].body.model,'@cf/openai/gpt-oss-120b');
  assert.equal(router.usage().groq_requests,before);assert.equal(router.usage().groq_tokens,8500);
  assert.ok(Math.abs(router.usage().neurons-(100*.031818+50*.068182))<.001);
});
test('Cloudflare backs Groq up when Groq refuses, and Groq is then skipped for the minute',async()=>{
  const {router,calls}=make({primary:'groq',tiers:['groq','deterministic']},async url=>isChat(url)?cfChat():{ok:false,status:429,json:async()=>({error:{message:'tokens per day'}})});
  const r=await router.route({prompt:'Rename'},models);
  assert.equal(r.pick,'fast');assert.deepEqual(calls.map(c=>isChat(c.url)),[false,true]);
  await router.route({prompt:'Rename'},models);
  assert.equal(calls.filter(c=>!isChat(c.url)).length,1);
});
test('a failing Cloudflare leaves the Groq answer or error intact and never loops',async()=>{
  const {router,calls}=make({primary:'groq',tiers:['groq','deterministic']},async url=>isChat(url)?{ok:false,status:500,json:async()=>({})}:{ok:false,status:500,json:async()=>({error:{message:'groq down'}})});
  const r=await router.route({prompt:'Rename'},models);
  assert.equal(r.tier,'deterministic');assert.equal(r.attempts[0].status,'fallback');
  assert.equal(calls.length,2);
});

test('Cloudflare chat reserves the maximum output before sending and resets its budget at UTC midnight',async()=>{
  const {router,calls}=make({cloudflare_neurons:100},async()=>cfChat());
  await assert.rejects(router.callTier('cloudflare-chat',{messages:[{role:'user',content:'Hello'}]}),/budget exhausted/);
  assert.equal(calls.length,0);
  const day=Date.UTC(2026,9,5,23,59);
  router.now=()=>day;
  router.usage().neurons=99;
  router.now=()=>day+120000;
  assert.equal(router.usage().neurons,0);
});

test('Cloudflare keeps the simple text destination available after Groq daily requests are spent',async()=>{
  const {router}=make({groq_destination:true,tiers:['deterministic']});
  router.usage().groq_requests=1000;
  const result=await router.route({prompt:'Search documentation'},models,{codex:{remaining:0},claude:{remaining:0},gemini:{remaining:0}});
  assert.equal(result.pick,'groq:gpt-oss-120b');
});
test('saved OpenRouter settings migrate away and the spill share is validated',()=>{
  const c=config({tiers:['openrouter','groq'],primary:'openrouter'});
  assert.deepEqual(c.tiers,['cloudflare','groq','deterministic']);
  assert.equal(c.primary,'cloudflare');
  assert.throws(()=>config({tiers:['nope']}),/Invalid tiers/);
  assert.throws(()=>config({groq_spill:2}),/Invalid groq_spill/);
  assert.equal(config({}).groq_spill,.8);
});
test('tokens Groq reports for dictation and titles count toward the router day',()=>{
  const {router}=make();
  router.recordGroqTokens(1200);router.recordGroqTokens(NaN);router.recordGroqTokens(0);
  assert.equal(router.usage().groq_tokens,1200);assert.equal(router.usage().groq_requests,1);
});
test('Groq replaces reservations with actual tokens in daily and minute counters',async()=>{
  const {router}=make({primary:'groq'},async()=>{const response=groq();const read=response.json;response.json=async()=>({...await read(),usage:{total_tokens:100}});return response;});
  await router.route({prompt:'Rename'},models);await router.route({prompt:'Rename'},models);
  assert.equal(router.usage().groq_tokens,200);assert.deepEqual(router.usage().minutes.map(m=>m.tokens),[100,100]);
});

test('old estimates migrate once without clearing provider blocks or request counts',()=>{
  const day=new Date().toISOString().slice(0,10);
  const router=new Router({store:{get:()=>({day,neurons:10000,groq_tokens:73044,groq_requests:27,cf_blocked:true,minutes:[]}),set:()=>{}}});
  const u=router.usage();assert.equal(u.neurons,0);assert.equal(u.groq_tokens,0);assert.equal(u.groq_requests,27);assert.equal(u.cf_blocked,true);assert.equal(u.legacy_estimates.neurons,10000);
  u.neurons=42;assert.equal(router.usage().neurons,42);
});

test('local budget failures are distinguished from provider quota failures',async()=>{
  const {router}=make({cloudflare_neurons:1});
  const r=await router.route({prompt:'Debug'},models);
  assert.equal(r.attempts[0].reason,'local budget exhausted');
});
test('Clef sends several typed questions, redacts credentials, and parses the published answer schema',async()=>{const {router,calls,logs}=make();const r=await router.route({prompt:'Debug architecture token=test-secret-value',project:'x'},models);assert.equal(r.tier,'cloudflare');assert.equal(r.pick,'deep');assert.equal(r.action,'continue');assert.equal(calls[0].body.model,'clef-flash');assert.equal(Object.keys(calls[0].body.questions).length,5);assert.ok(!JSON.stringify(calls).includes('test-secret-value'));assert.ok(!JSON.stringify(logs).includes('test-secret-value'));});
test('429 and 3036 fall to Groq; exhausted primary is skipped on subsequent calls',async()=>{for(const status of [429,400]){const {router,calls}=make({},async url=>url.includes('cloudflare')?{ok:false,status,json:async()=>({errors:[{code:3036,message:'allocation used'}]})}:groq());assert.equal((await router.route({prompt:'Rename field',project:'p'},models)).tier,'groq');assert.equal((await router.route({prompt:'Rename field',project:'p'},models)).tier,'groq');assert.equal(calls.filter(c=>c.url.includes('cloudflare')).length,1);}});
test('timeout or two unavailable services fall through without blocking',async()=>{const {router}=make({},async()=>{throw Error('timeout');});assert.equal((await router.route({prompt:'Fix a typo'},models)).tier,'deterministic');});
test('disabled tiers and private projects make no external requests',async()=>{for(const settings of [{tiers:['deterministic']},{never_send:['private']},{primary:'deterministic'}]){const {router,calls}=make(settings);assert.equal((await router.route({prompt:'Investigate',project:'private'},models)).tier,'deterministic');assert.equal(calls.length,0);}});
test('low confidence retries exactly once on regular Clef then uses configured default',async()=>{const {router,calls}=make({default_model:'fast'},async()=>cf('backend',.2));const r=await router.route({prompt:'Investigate'},models);assert.equal(r.pick,'fast');assert.equal(r.retries,1);assert.deepEqual(calls.map(c=>c.body.model),['clef-flash','clef']);});
test('vision is enforced even for a bad semantic pick, caps swap to a ranked usable model',async()=>{const {router}=make({},async()=>cf('general',.9,1.5));assert.notEqual((await router.route({prompt:'Inspect image',screenshot:true},models)).pick,'other');const r=await router.route({prompt:'Debug'},models,{codex:{remaining:0}});assert.equal(r.pick,'other');});
test('screenshot uses regular Clef with JPEG copy, original attachment remains intact',async()=>{const {router,calls}=make();router.image=async()=> 'smallJPEG';const state={prompt:'Inspect screenshot',screenshot:true,attachments:['original.png']};await router.route(state,models);assert.equal(calls[0].body.model,'clef');assert.deepEqual(calls[0].body.images,[{content_type:'image/jpeg',base64:'smallJPEG'}]);assert.deepEqual(state.attachments,['original.png']);});
test('continuity preserves native sessions at the context limit and keeps other routing triggers',()=>{const c=config();const s={prompt:'a'.repeat(400),context_tokens:10000,previous:deep};assert.equal(continuity(s,fast,{continuation:true},c).action,'continue');assert.equal(continuity(s,deep,{continuation:true},c).action,'continue');assert.equal(continuity(s,other,{},c).reason,'provider changed');assert.equal(continuity({...s,new_chat:true},deep,{},c).reason,'user requested');assert.equal(continuity(s,deep,{continuation:false},c).reason,'unrelated task');assert.equal(continuity(s,deep,{},config({session_mode:'always_new'})).reason,'always new');});
test('same-provider models are re-picked every turn; caps permit switching',async()=>{const {router}=make({hysteresis:.3},async()=>cf('backend'));const near={...fast,complexity:.7};assert.equal((await router.route({prompt:'Debug',previous:near},[near,deep])).pick,'deep');assert.equal((await router.route({prompt:'Debug',previous:near},[near,deep],{codex:{remaining:0}})).exhausted,true);assert.equal((await make({switching:false},async()=>cf('backend')).router.route({prompt:'Debug',previous:near},[near,deep])).pick,'fast');});
test('legacy shadow settings migrate to manual without classifier calls; benchmarks still classify',async()=>{
  const {router,calls}=make({router_mode:'shadow'});
  assert.equal(config({router_mode:'shadow'}).router_mode,'manual');
  assert.equal((await router.route({prompt:'Debug',manual_pick:'fast'},models)).pick,'fast');
  assert.equal(calls.length,0);
  assert.equal((await router.route({prompt:'Debug',benchmark:true},models)).tier,'cloudflare');
  assert.equal(calls.length,1);
});
test('configuration rejects invalid data; deterministic cannot be disabled; import drops secrets',()=>{assert.deepEqual(config({tiers:[]}).tiers,['deterministic']);for(const bad of [{confidence:2},{summary_start:.9},{router_mode:'bad'},{image_bytes:200000},{models:{fast:{context:10}}},{never_send:'private'},{timeout_ms:6000}])assert.throws(()=>config(bad));assert.ok(!JSON.stringify(config({apiKey:'secret'})).includes('secret'));});
test('budgets reserve before calls, and cap checks include the weekly window',async()=>{const {router,calls}=make({tiers:['cloudflare','groq','deterministic'],cloudflare_neurons:1,groq_rpd:1});await router.route({prompt:'Rename'},models);await router.route({prompt:'Rename'},models);assert.equal(calls.length,1);const r=await router.route({prompt:'Debug'},models,{codex:{remaining:99,secondary:{remaining:0}}});assert.equal(r.pick,'other');});
test('Groq destination is only available for simple text after all CLI quotas are capped',async()=>{const {router}=make({groq_destination:true,tiers:['deterministic']});const q={codex:{remaining:0},claude:{remaining:0}};assert.equal((await router.route({prompt:'Translate this brief note'},models,q)).pick,GROQ_MODEL.id);assert.equal((await router.route({prompt:'Debug architecture'},models,q)).exhausted,true);assert.equal((await router.route({prompt:'Translate',screenshot:true},models,q)).exhausted,true);});
test('redaction handles private keys, common tokens, passwords, and credential URLs',()=>{const r=redact('password="hidden" sk-123456789012 https://user:pass@example.com -----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----');for(const s of ['hidden','123456789012','user:pass','abc'])assert.ok(!r.includes(s));});
test('document tasks cannot fall back to the Groq destination without file tools',async()=>{
  const {router}=make({groq_destination:true,tiers:['deterministic']});
  assert.equal((await router.route({prompt:'Read my brief feedback',attachments:['feedback.json']},models,{codex:{remaining:0},claude:{remaining:0}})).exhausted,true);
});

test('invalid retry confidence or complexity falls through to Groq',async()=>{
  for(const bad of [{confidence:2},{confidence:-1},{complexity:6}]) {
    let cfCalls=0;
    const {router}=make({},async url=>{
      if(!url.includes('cloudflare'))return groq();
      const response=cf('backend',++cfCalls===1?.2:.9);
      if(cfCalls===2){const read=response.json;response.json=async()=>{const data=await read();if(bad.confidence!=null)data.result.answers.focus.confidence=bad.confidence;if(bad.complexity!=null)data.result.answers.complexity.score=bad.complexity;return data;};}
      return response;
    });
    const r=await router.route({prompt:'Investigate'},models);
    assert.equal(r.tier,'groq');assert.equal(r.pick,'fast');assert.equal(cfCalls,2);
  }
});

test('healthy quotas are preferred, low quotas remain usable and manual picks stay explicit',async()=>{
  const {router}=make({tiers:['deterministic']});
  const q={codex:{remaining:10},claude:{remaining:100}};
  assert.equal((await router.route({prompt:'Debug'},models,q)).pick,'other');
  assert.equal((await router.route({prompt:'Debug',manual_pick:'deep'},models,q)).pick,'deep');
  assert.equal((await router.route({prompt:'Debug'},models,{codex:{remaining:10},claude:{remaining:5}})).pick,'deep');
});

test('brand quota never bypasses an exhausted provider window',async()=>{
  const {router}=make({tiers:['deterministic']});
  const opus={...other,brand:'opus'};
  assert.equal((await router.route({prompt:'Debug'},[opus],{claude:{remaining:0},opus:{remaining:100}})).exhausted,true);
});

test('Claude through Antigravity is judged by its own Claude and GPT pool, not Gemini or Claude Code',async()=>{
  const {router}=make({tiers:['deterministic']});
  const agySonnet={id:'gemini:claude-sonnet-5-5-high',agent:'gemini',model:'claude-sonnet-5-5-high',company:'Anthropic',context:200000,complexity:.5};
  const agyOpus={...agySonnet,id:'gemini:claude-opus-5-5-high',model:'claude-opus-5-5-high',brand:'opus'};
  const neon={id:'gemini-4-neon-high',agent:'gemini',model:'gemini-4-neon-high',company:'Google',context:200000,complexity:.5};
  const claudeGpt={remaining:100,secondary:{remaining:100}};
  // The screenshot's case: Gemini's week nearly spent, Claude and GPT untouched. Only Neon is low.
  let r=await router.route({prompt:'Debug'},[neon,agySonnet],{gemini:{remaining:100,secondary:{remaining:8}},antigravityClaudeGpt:claudeGpt});
  assert.equal(r.pick,agySonnet.id);
  // A spent Gemini pool or Claude Code Opus window leaves the Antigravity Claude models usable.
  r=await router.route({prompt:'Debug'},[neon,agySonnet,agyOpus],{gemini:{remaining:0},opus:{remaining:0},antigravityClaudeGpt:claudeGpt});
  assert.deepEqual(r.eligible_models,[agySonnet.id,agyOpus.id]);
  // A spent Claude and GPT pool caps them even while Gemini has usage.
  r=await router.route({prompt:'Debug'},[neon,agySonnet],{gemini:{remaining:100},antigravityClaudeGpt:{remaining:0}});
  assert.deepEqual(r.eligible_models,[neon.id]);
});

test('Groq decisions require real booleans for continuity and capability checks',async()=>{
  const {router}=make({primary:'groq'},async()=>({ok:true,status:200,json:async()=>({choices:[{message:{content:JSON.stringify({pick:'fast',confidence:.9,complexity:.2,needs_vision:false,needs_long_context:false,continuation:'false'})}}]})}));
  assert.equal((await router.route({prompt:'Debug'},models)).tier,'deterministic');
});

test('manual Sonnet with unknown vision metadata stays selected for screenshots in every routing mode',async()=>{
  const sonnet={id:'claude-sonnet-5-5-high',agent:'claude',effort:'high',label:'Claude Sonnet 5.5 High'};
  for(const router_mode of ['manual','auto']) {
    const {router,calls,logs}=make({router_mode});
    const r=await router.route({prompt:'Investigate this screenshot',manual_pick:sonnet.id,screenshot:true,previous:deep},[...models,sonnet]);
    assert.equal(r.pick,sonnet.id);
    assert.equal(r.manual_pick,sonnet.id);
    assert.equal(r.reason,'provider changed');
    assert.equal(logs[0].manual_pick,sonnet.id);
    assert.equal(calls.length,0,'manual sends do not invoke an external classifier');
  }
});

test('Claude, Gemini and Codex with missing metadata remain screenshot candidates and keep original attachments',async()=>{
  const imageModels=[
    {id:'claude-opus-5-5-medium',model:'claude-opus-5-5',agent:'claude'},
    {id:'claude-sonnet-5-5-high',model:'claude-sonnet-5-5',agent:'claude'},
    {id:'gemini-3.8-flash-high',model:'gemini-3.8-flash-high',agent:'gemini'},
    {id:'gpt-6.1-sol-medium',model:'gpt-6.1-sol',agent:'codex'},
  ];
  const {router}=make({},async()=>cf('visual'));router.image=async()=>'routing-only-JPEG';
  const attachments=['original screenshot.png'];
  const r=await router.route({prompt:'Inspect screenshot',screenshot:true,attachments},imageModels);
  assert.deepEqual(r.eligible_models,imageModels.map(m=>m.id));
  assert.ok(imageModels.some(m=>m.id===r.pick));
  assert.deepEqual(attachments,['original screenshot.png']);
});

test('explicit no-vision overrides and unknown text models stay excluded',async()=>{
  const {router,calls}=make({models:{'claude-sonnet-5-5-high':{vision:false}}});
  const r=await router.route({prompt:'Inspect screenshot',screenshot:true},[
    {id:'claude-sonnet-5-5-high',model:'claude-sonnet-5-5',agent:'claude'},
    {id:'gpt-oss-120b',model:'gpt-oss-120b',agent:'gemini'},
  ]);
  assert.equal(r.exhausted,true);assert.equal(calls.length,0);
});

test('an incompatible, capped, disabled or missing manual pick fails instead of dispatching another model',async()=>{
  const cases=[
    [{manual_pick:'other',screenshot:true},{},{},/does not support images/],
    [{manual_pick:'deep'},{codex:{remaining:0}},{},/out of usage/],
    [{manual_pick:'deep'},{codex:{remaining:90,secondary:{remaining:0}}},{},/out of usage/],
    [{manual_pick:'deep'},{},{models:{deep:{enabled:false}}},/disabled/],
    [{manual_pick:'missing'},{},{},/unavailable/],
    [{manual_pick:'fast',required_context_tokens:15000},{},{},/insufficient context/],
  ];
  for(const [state,quotas,settings,message] of cases){
    const {router,calls}=make(settings);
    await assert.rejects(router.route({prompt:'Task',...state},models,quotas),message);
    assert.equal(calls.length,0);
  }
});

test('manual selections skip classifier-inferred vision or context requirements',async()=>{
  const {router,calls}=make({router_mode:'auto'},async()=>{
    const response=cf('backend');const read=response.json;
    response.json=async()=>{const data=await read();data.result.answers.needs_long_context.noul=1;return data;};
    return response;
  });
  assert.equal((await router.route({prompt:'Task',manual_pick:'fast'},models)).pick,'fast');
  assert.equal(calls.length,0);
});

test('the fallback session ceiling uses the reported window when the harness cannot compact', () => {
  // The chat that kept losing its Claude session: 129 "percent" of 128k was 165k tokens of a 1M window.
  const c = config();
  const sonnet = { id: 'fallback-model', agent: 'test-cli', context: c.policy.default_context };
  const state = { prompt: 'continue', context_tokens: 165000, previous: sonnet };
  assert.equal(continuity(state, sonnet, { continuation: true }, c).reason, 'target context threshold', 'without the known window the old behaviour');
  const known = { ...state, context_windows: { [sonnet.id]: 1000000 } };
  assert.deepEqual(continuity(known, sonnet, { continuation: true }, c), { action: 'continue', reason: 'session compatible', context_pct: 17, cache_break: false });
  assert.equal(continuity({ ...known, context_tokens: 850000 }, sonnet, { continuation: true }, c).reason, 'target context threshold', 'a genuinely full window still starts a new session');
});

test('runtime refreshes benchmark feeds once through the injected fetcher and never in tests that opt out', async t => {
  const { runtime } = require('../lib/routing-runtime.ts');
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'routing-runtime-feeds-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw Error('network must not be used'); };
  t.after(() => { globalThis.fetch = realFetch; });
  const values = {};
  const context = { globalState: { get: (key, fallback) => values[key] ?? fallback, update: async (key, value) => { values[key] = value; } }, secrets: { get: async () => '' } };
  const models = [{ id: 'gemini-4-neon-high', model: 'gemini-4-neon-high', agent: 'gemini' }];
  const calls = [];
  const cache = { fetchedAt: Date.now(), families: ['gemini-4-neon'], sources: { epoch: { at: 1, models: { 'gemini-4-neon': { metrics: { science: { v: 96, s: 100 } } } } } } };
  const rt = runtime(context, () => models, dir, { refreshFeeds: async (args) => { calls.push(args); return cache; } });
  rt.router.getBenchmarks();
  rt.router.getBenchmarks();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 1, 'one refresh while the first is running and the cache is fresh');
  assert.deepEqual(calls[0].models, models);
  assert.equal(rt.router.getBenchmarks()['gemini-4-neon'].metrics.science.v, 96);
  assert.equal(values.routingBenchmarkFeeds, cache);

  const off = runtime({ globalState: { get: (_k, d) => d, update: async () => {} }, secrets: { get: async () => '' } }, () => models, dir, { refreshFeeds: null });
  assert.deepEqual(off.router.getBenchmarks(), {});
});

// When the selector decides: within the chat's CLI every turn, across CLIs only when the current one cannot continue.
const astra={id:'gpt-6.2-astra-high',agent:'codex',model:'gpt-6.2-astra',effort:'high',context:400000,vision:true};
const neon={id:'gemini-4-neon-high',agent:'gemini',model:'gemini-4-neon',effort:'high',context:1000000,vision:true};
const opusHigh={id:'claude-opus-5-5-high',agent:'claude',model:'claude-opus-5-5',brand:'opus',effort:'high',context:1000000,vision:true};
const opusMedium={...opusHigh,id:'claude-opus-5-5-medium',effort:'medium'};
const sonnetHigh={id:'claude-sonnet-5-5-high',agent:'claude',model:'claude-sonnet-5-5',brand:'sonnet',effort:'high',context:1000000,vision:true};
const fleet=[astra,neon,opusHigh,opusMedium,sonnetHigh];
test('a chat stays on its CLI while one of its models can take the turn, and leaves it once that CLI is spent',async()=>{
  const {router}=make({tiers:['deterministic'],balance_providers:false});
  const onCodex=await router.route({prompt:'Continue the backend refactor',previous:astra},fleet);
  assert.equal(onCodex.pick,astra.id);assert.equal(onCodex.action,'continue');
  const spent=await router.route({prompt:'Continue the backend refactor',previous:astra},fleet,{codex:{remaining:0,resetsAt:Date.now()/1000+3600}});
  assert.notEqual(spent.pick,astra.id);assert.equal(spent.excluded_models[astra.id],'quota exhausted');assert.equal(spent.reason,'provider changed');
  const onNeon=await router.route({prompt:'Design the layout',previous:neon},fleet,{codex:{remaining:0}});
  assert.equal(onNeon.pick,neon.id,'Neon keeps the chat until its usage runs out');
  if(onNeon.provider_hold) assert.equal(onNeon.provider_hold.agent,'gemini');
  const neonSpent=await router.route({prompt:'Design the layout',previous:neon},fleet,{codex:{remaining:0},gemini:{remaining:0}});
  assert.equal(fleet.find(m=>m.id===neonSpent.pick).agent,'claude');
});
test('the selector moves between models of the same CLI by the task, without a session handoff',async()=>{
  const {router}=make({tiers:['deterministic'],balance_providers:false});
  const hard=await router.route({prompt:'Debug the race in the session store',previous:sonnetHigh},fleet);
  assert.equal(hard.pick,opusHigh.id);assert.equal(hard.action,'continue');
  const quick=await router.route({prompt:'Fix the typo in the README',previous:opusHigh},fleet);
  assert.equal(fleet.find(m=>m.id===quick.pick).agent,'claude');assert.equal(quick.action,'continue');
});
test('a session the router drops anyway frees the choice across CLIs',async()=>{
  const {router}=make({tiers:['deterministic'],balance_providers:false});
  const fresh=await router.route({prompt:'Debug the race in the session store',previous:neon,new_chat:true},fleet);
  assert.equal(fresh.provider_hold,undefined);
});
test('with every model spent the decision says what it waits for and when the first comes back',async()=>{
  const {router}=make({tiers:['deterministic']});const now=Date.now()/1000;
  const r=await router.route({prompt:'continue',previous:astra},[astra,neon],{codex:{remaining:0,resetsAt:now+7200},gemini:{remaining:0,resetsAt:now+1800}});
  assert.equal(r.exhausted,true);assert.deepEqual(r.waiting_on,[astra.id,neon.id]);assert.ok(Math.abs(r.retry_at-(now+1800)*1000)<1000);
});

test('code picks the cheapest model within the difficulty margin of the leader for Clef\'s focus', async () => {
  const opus={id:'claude-opus-5-5-max',model:'claude-opus-5-5',effort:'max',agent:'claude',context:200000};
  const sonnet={id:'claude-sonnet-5-5-medium',model:'claude-sonnet-5-5',effort:'medium',agent:'claude',context:200000};
  const haiku={id:'claude-haiku-4-5',model:'claude-haiku-4-5',agent:'claude',context:200000};
  const fleet=[opus,sonnet,haiku];
  // Bundled visual fit: Opus 85, Sonnet 79, Haiku 48. Routine work allows 20 points, expert work 5.
  const route=async(focus,complexity,prompt='Make the layout nicer')=>(await make({},async()=>cf(focus,.9,complexity)).router.route({prompt},fleet));
  const routine=await route('visual',1);
  assert.equal(routine.pick,sonnet.id);
  assert.equal((await route('visual',3)).pick,opus.id,'expert work goes to the leader');
  // Writing: Sonnet 82, Haiku 67, Opus 54; trivial work allows 30 points, so the cheapest good-enough model is Haiku.
  assert.equal((await route('writing',0,'Fix a typo')).pick,haiku.id);
  assert.equal((await route('writing',2,'Rewrite the README')).pick,sonnet.id);
  const tight=await make({policy:{margin_routine:.05}},async()=>cf('visual',.9,1)).router.route({prompt:'Make the layout nicer'},fleet);
  assert.equal(tight.pick,opus.id,'policy margins are configurable');
});
test('a bare "continue" is routed on the last real prompt', () => {
  const { continuedPrompt } = require('../lib/routing-runtime.ts');
  const messages = [{ role: 'user', text: 'build this app' }, { role: 'assistant', text: 'limit reached' }, { role: 'user', text: 'continue' }];
  assert.equal(continuedPrompt(messages, 'Continue.'), 'build this app');
  assert.equal(continuedPrompt(messages, 'keep going'), 'build this app');
  assert.equal(continuedPrompt(messages, 'continue the migration'), 'continue the migration');
  assert.equal(continuedPrompt([], 'continue'), 'continue');
});

test('screenshot turns already run full Clef and never send a duplicate image retry on low confidence', async () => {
  const { router, calls } = make({ default_model: 'fast' }, async () => cf('backend', .15));
  router.image = async () => 'smallJPEG';
  const r = await router.route({ prompt: 'Inspect screenshot', screenshot: true, attachments: ['shot.png'] }, models);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.model, 'clef');
  assert.equal(r.retries, 0);
  assert.equal(r.used_default, true);
});

test('timed-out, network-failed, and HTTP-error routing calls refund their reserved budget and lease', async () => {
  for (const fetcher of [
    async () => { throw Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }); },
    async () => { throw new Error('fetch failed'); },
    async () => ({ ok: false, status: 503, json: async () => ({ error: { message: 'unavailable' } }) }),
  ]) {
    const { router } = make({ tiers: ['cloudflare', 'deterministic'] }, fetcher);
    router.image = async () => 'smallJPEG';
    const settled = [];
    await assert.rejects(router.callTier('cloudflare', { state: { screenshot: true }, images: [{ content_type: 'image/jpeg', base64: 'smallJPEG' }], questions: {} }, false, { cap: 5000, lease: () => ({ settle: (n) => settled.push(n) }) }));
    assert.equal(router.usage().neurons, 0, 'failed Cloudflare call must refund reserved Neurons');
    assert.deepEqual(settled, [0], 'failed Cloudflare call must settle lease to 0');
    const r = await router.route({ prompt: 'Inspect screenshot', screenshot: true }, models);
    assert.equal(r.tier, 'deterministic');
    assert.equal(router.usage().neurons, 0);
  }
  // Groq failed calls also refund reserved tokens and request count.
  const { router: groqRouter } = make({ primary: 'groq', tiers: ['groq', 'deterministic'] }, async () => { throw new Error('fetch failed'); });
  await groqRouter.route({ prompt: 'Rename variable' }, models);
  assert.equal(groqRouter.usage().groq_tokens, 0);
  assert.equal(groqRouter.usage().groq_requests, 0);
  assert.equal(groqRouter.usage().minutes.length, 0);
});

test('unhelpful full-Clef retries stop for the day after three misses', async () => {
  const many = Array.from({ length: 12 }, (_, i) => ({ id: `model-${i}`, agent: ['codex', 'claude', 'gemini'][i % 3], effort: i % 2 ? 'high' : 'low', context: 200000, vision: true, complexity: .2 + (i % 5) * .15 }));
  const { router: breaker, calls: breakerCalls } = make({ default_model: 'model-0' }, async () => cf('general', .085, 1.5));
  for (let i = 0; i < 3; i++) {
    const res = await breaker.route({ prompt: `Turn ${i}` }, many);
    assert.equal(res.retries, 1);
    assert.equal(res.used_default, true);
    assert.equal(res.pick, 'model-0');
  }
  assert.equal(breakerCalls.length, 6);
  // 4th turn: circuit breaker suppresses the 6.3x-pricier full Clef retry.
  const fourth = await breaker.route({ prompt: 'Turn 3' }, many);
  assert.equal(fourth.retries, 0);
  assert.equal(breakerCalls.length, 7);
  assert.equal(breakerCalls.at(-1).body.model, 'clef-flash');
});

test('Groq lower server RPD header does not inflate groq_requests or force premature Cloudflare spillover', async () => {
  const { Router } = require('../lib/routing.ts');
  let saved = {};
  const calls = [];
  let remaining = 99;
  const router = new Router({
    getConfig: () => ({ groq_rpd: 1000, groq_spill: 0.8 }),
    getGroqModel: () => 'openai/gpt-oss-120b',
    secrets: { get: async (k) => ({ groqApiKey: 'g', routingCloudflareAccount: 'a'.repeat(32), routingCloudflareToken: 'c' })[k] || '' },
    store: { get: () => saved, set: (v) => { saved = v; } },
    log: () => {},
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ url, body });
      if (url.includes('groq.com')) {
        const headers = new Map([
          ['x-ratelimit-limit-requests', '100'],
          ['x-ratelimit-remaining-requests', String(remaining)],
          ['x-ratelimit-remaining-tokens', '7500'],
        ]);
        return { ok: true, status: 200, headers, json: async () => ({ choices: [{ message: { content: 'Cleaned.' } }], usage: { total_tokens: 420 } }) };
      }
      return { ok: true, status: 200, headers: new Map(), json: async () => ({ choices: [{ message: { content: 'CF Cleaned.' } }], usage: { prompt_tokens: 300, completion_tokens: 120 } }) };
    },
  });

  // First call: server reports 99/100 remaining -> 1 used (not 1000 - 99 = 901).
  await router.call('groq', { messages: [{ role: 'user', content: 'hi' }], reasoning_effort: 'low', max_tokens: 2048 });
  assert.equal(router.usage().groq_rpd_limit, 100);
  assert.equal(router.usage().groq_requests, 1);
  assert.equal(router.groqNearLimit(), false);
  assert.equal(calls[0].body.reasoning_effort, 'low');

  // Second call stays on Groq instead of spilling to Cloudflare.
  remaining = 98;
  await router.call('groq', { messages: [{ role: 'user', content: 'second' }], reasoning_effort: 'low', max_tokens: 2048 });
  assert.equal(calls.length, 2);
  assert.ok(calls[1].url.includes('groq.com'));
  assert.equal(router.usage().groq_requests, 2);

  // Once 80 of 100 are genuinely consumed (remaining=20), spillover triggers cleanly.
  remaining = 20;
  await router.call('groq', { messages: [{ role: 'user', content: 'third' }], reasoning_effort: 'low', max_tokens: 2048 });
  assert.equal(router.usage().groq_requests, 80);
  assert.equal(router.groqNearLimit(), true);
  await router.call('groq', { messages: [{ role: 'user', content: 'fourth' }], reasoning_effort: 'low', max_tokens: 2048 });
  assert.ok(calls.at(-1).url.includes('cloudflare'), 'spills to Cloudflare at 80% of the real server RPD');
  assert.equal(calls.at(-1).body.reasoning_effort, 'low', 'forwards low reasoning_effort to Cloudflare gpt-oss');

  // Self-heal: previously inflated persisted count (e.g. 908 requests with 1,735 tokens) resets on load.
  const today = new Date().toISOString().slice(0, 10);
  const healed = new Router({
    store: { get: () => ({ day: today, accounting_version: 2, neurons: 0, groq_requests: 908, groq_tokens: 1735, minutes: [], destination_turns: {} }), set: () => {} },
  });
  assert.equal(healed.usage().groq_requests, 0);
  assert.equal(healed.groqNearLimit(), false);

  // Qwen3 models translate fast reasoning_effort='low' to 'none' on Groq.
  const qwenCalls = [];
  const qwenRouter = new Router({
    getConfig: () => ({}),
    getGroqModel: () => 'qwen/qwen3.8-27b',
    secrets: { get: async (k) => ({ groqApiKey: 'g' })[k] || '' },
    store: { get: () => ({}), set: () => {} },
    log: () => {},
    fetchImpl: async (_url, init) => {
      qwenCalls.push(JSON.parse(init.body));
      return { ok: true, status: 200, headers: new Map(), json: async () => ({ choices: [{ message: { content: 'ok' } }], usage: { total_tokens: 50 } }) };
    },
  });
  await qwenRouter.callTier('groq', { messages: [{ role: 'user', content: 'clean' }], reasoning_effort: 'low', max_tokens: 512 });
  assert.equal(qwenCalls[0].reasoning_effort, 'none');
});

test('parseGroqResetMs parses retry-after and x-ratelimit-reset-tokens headers and Groq uses compact TPM reservation', async () => {
  const { Router, parseGroqResetMs } = require('../lib/routing.ts');
  assert.equal(parseGroqResetMs(new Headers({ 'retry-after': '4' })), 4000);
  assert.equal(parseGroqResetMs(new Headers({ 'x-ratelimit-reset-tokens': '3.2s' })), 3200);
  assert.equal(parseGroqResetMs(new Headers({ 'x-ratelimit-reset-tokens': '1m2s' })), 60000);
  assert.equal(parseGroqResetMs(new Headers({ 'x-ratelimit-reset-tokens': '250ms' })), 1000);
  assert.equal(parseGroqResetMs(new Headers()), 60000);

  // Reserve realistic output tokens without shrinking wire max_tokens, and respect short 429 retry-after.
  let clock = 100000;
  let nextStatus = 200;
  const calls = [];
  const router = new Router({
    now: () => clock,
    getConfig: () => ({ groq_tpm: 8000, groq_spill: 0.8 }),
    secrets: { get: async (k) => ({ groqApiKey: 'g', routingCloudflareAccount: 'a'.repeat(32), routingCloudflareToken: 'c' })[k] || '' },
    store: { get: () => ({}), set: () => {} },
    log: () => {},
    fetchImpl: async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      if (url.includes('groq.com')) {
        if (nextStatus === 429) {
          return { ok: false, status: 429, headers: new Headers({ 'retry-after': '5' }), json: async () => ({ error: { message: 'rate limit' } }) };
        }
        return {
          ok: true, status: 200,
          headers: new Headers({ 'x-ratelimit-limit-tokens': '8000', 'x-ratelimit-remaining-tokens': '5000' }),
          json: async () => ({ choices: [{ message: { content: 'Groq OK.' } }], usage: { total_tokens: 600 } }),
        };
      }
      return { ok: true, status: 200, headers: new Headers(), json: async () => ({ choices: [{ message: { content: 'CF OK.' } }], usage: { prompt_tokens: 200, completion_tokens: 100 } }) };
    },
  });

  // Seed 6,200 tokens in current minute: max_tokens=2048 would exceed 8,000 TPM if reserved in full,
  // but reserve_output_tokens=400 keeps the call on fast Groq while sending max_tokens=2048 on the wire.
  router.usage().minutes.push({ at: clock, tokens: 6200 });
  const out = await router.call('groq', {
    messages: [{ role: 'user', content: 'short dictation' }],
    max_tokens: 2048,
    reserve_output_tokens: 400,
    reasoning_effort: 'low',
  });
  assert.equal(out, 'Groq OK.');
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.includes('groq.com'));
  assert.equal(calls[0].body.max_tokens, 2048);
  assert.equal(router.usage().groq_tpm_limit, 8000);

  // 429 with retry-after: 5 blocks Groq for 5 s, not 60 s.
  router.usage().minutes = [];
  nextStatus = 429;
  const fallback = await router.call('groq', {
    messages: [{ role: 'user', content: 'after limit' }],
    max_tokens: 2048,
    reserve_output_tokens: 400,
    reasoning_effort: 'low',
  });
  assert.equal(fallback, 'CF OK.');
  assert.equal(router.usage().groq_blocked_until, clock + 5000);
  assert.equal(calls.at(-1).body.reasoning_effort, 'low');

  // 6 s later Groq is unblocked again.
  clock += 6000;
  nextStatus = 200;
  const recovered = await router.call('groq', {
    messages: [{ role: 'user', content: 'recovered' }],
    max_tokens: 2048,
    reserve_output_tokens: 400,
    reasoning_effort: 'low',
  });
  assert.equal(recovered, 'Groq OK.');
  assert.ok(calls.at(-1).url.includes('groq.com'));
});
