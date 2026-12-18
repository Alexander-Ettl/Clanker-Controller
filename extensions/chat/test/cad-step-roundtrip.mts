import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

// Give this test only the package's locally built/pinned OCCT pairs, never third-party JS.
const [fastDir, stockDir, ...fixtures] = process.argv.slice(2);
if (!fastDir || !stockDir || !fixtures.length) {
  throw Error('Usage: cad-step-roundtrip.mts <fast-pair-dir> <stock-pair-dir> <STEP-or-IGES-files...>');
}
const digest = (result: unknown) => createHash('sha256').update(JSON.stringify(result)).digest('hex');
async function load(dir:string) {
  const realm = vm.createContext({console,performance,TextDecoder,TextEncoder,URL,WebAssembly,setTimeout,clearTimeout}, {codeGeneration:{strings:false,wasm:true}});
  vm.runInContext(fs.readFileSync(path.join(dir,'occt-import-js.js'),'utf8')+';globalThis.factory=occtimportjs;', realm);
  const api = await realm.factory({wasmBinary:fs.readFileSync(path.join(dir,'occt-import-js.wasm')),print(){},printErr(){}});
  return {api, bytes(input:Buffer){realm.input=input;return vm.runInContext('Uint8Array.from(input)',realm);}};
}
const stock=await load(stockDir), parent=await load(fastDir), lane=await load(fastDir);
const params={linearDeflection:.001,angularDeflection:.5};
function withBytes(api:any, bytes:Uint8Array, use:(p:number)=>number|void) {
  const p=api._StepGroupAlloc(bytes.byteLength);
  assert(p>0);
  try {api.HEAPU8.set(bytes,p);return use(p);} finally {api._StepGroupFree(p);}
}
for(const file of fixtures) {
  const input=fs.readFileSync(file), fixture=path.basename(file);
  const isIges=/\.(?:iges|igs)$/i.test(file);
  const reader=isIges?'ReadIgesFile':'ReadStepFile';
  const expected=digest(stock.api[reader](stock.bytes(input),params));
  const bytes=parent.bytes(input);
  let jobs=0;
  if(isIges) {
    assert.equal(digest(parent.api[reader](bytes,params)),expected);
  } else {
    const buffers: Uint8Array[]=[];
    parent.api.sendStepGroup=(id:number,part:Uint8Array,def:number,angle:number)=>{
      assert.equal(id,buffers.length);
      lane.api.deliver=(output:Uint8Array)=>buffers.push(Uint8Array.from(output));
      withBytes(lane.api,part,p=>lane.api._StepGroupSolve(p,part.length,def,angle));
    };
    try {
      if(input.length<1048576){
        const n=parent.api.PrepareStepGroups(bytes,params);
        if(n>1){
          assert.equal(withBytes(parent.api,buffers[1],p=>parent.api._AttachStepGroup(1,p,buffers[1].length)),0);
          assert.equal(parent.api.PrepareStepGroups(bytes,params),-1);
          parent.api.DiscardPreparedStep();
          assert.equal(withBytes(parent.api,buffers[0],p=>parent.api._AttachStepGroup(0,p,buffers[0].length)),0);
        }
        parent.api.DiscardPreparedStep();buffers.length=0;
      }
      jobs=parent.api.PrepareStepGroups(bytes,params);
      if(jobs<0){
        parent.api.DiscardPreparedStep();
        assert.equal(digest(parent.api.ReadStepFile(bytes,params)),expected);
      }else{
        assert.equal(jobs,buffers.length);
        for(const [id,b] of buffers.entries()) {
          withBytes(parent.api,b,p=>{
            assert.equal(parent.api._AttachStepGroup(id,p,b.length),1);
            assert.equal(parent.api._AttachStepGroup(id,p,b.length),0);
          });
        }
        assert.equal(digest(parent.api.FinishStepGroups()),expected);
        buffers.length=0;
        assert.equal(parent.api.PrepareStepGroups(bytes,params),jobs);
        for(const [id,b] of buffers.entries()) {
          assert.equal(withBytes(parent.api,b,p=>parent.api._AttachStepGroup(id,p,b.length)),1);
        }
        const display=parent.api.FinishDisplayStepGroups();
        // Normalize only array representation; compare every original field and numeric value.
        for(const mesh of display.meshes){
          for(const attribute of [mesh.attributes?.position,mesh.attributes?.normal,mesh.index]){
            if(!attribute)continue;
            assert(ArrayBuffer.isView(attribute.array));
            attribute.array=Array.from(attribute.array as unknown as ArrayLike<number>);
          }
        }
        assert.equal(digest(display),expected);
      }
    } finally {parent.api.DiscardPreparedStep();delete parent.api.sendStepGroup;delete lane.api.deliver;}
  }
  console.log(JSON.stringify({fixture,rawSha256:expected,jobs,reader:isIges?'IGES':jobs<0?'STEP serial':'STEP prepared'}));
}
