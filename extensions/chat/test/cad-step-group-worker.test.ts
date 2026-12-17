'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { transformSync } = require('esbuild');

const file = path.resolve(__dirname, '../webview-src/scripts/cad-import-worker.ts');
const code = transformSync(fs.readFileSync(file, 'utf8'), {loader:'ts', target:'es2022'}).code;

function transaction(mode:'ok'|'wrong-id'|'double'|'lane-error'|'late', sizes=[1,1,1,1,1,1]) {
  const lanes:Array<{terminated:boolean}>=[];
  const held:Array<()=>void>=[];
  const attached:number[]=[], scheduled:number[]=[];
  let discarded=0, finished=0;
  class Lane {
    terminated=false;
    onerror:(event:{message:string})=>void;
    onmessage:(ev:{data:unknown})=>void;
    constructor(){lanes.push(this);}
    terminate(){this.terminated=true;}
    postMessage(m:{stepLaneModule?:unknown;id?:number;bytes?:ArrayBuffer}){
      if(m.stepLaneModule)return;
      scheduled.push(m.id);
      const send=()=>{
        if(this.terminated)return;
        if(mode==='lane-error')return this.onerror({message:'Synthetic mesh worker exit'});
        const data={stepResult:mode==='wrong-id'?255:m.id,data:m.bytes};
        this.onmessage({data});
        if(mode==='double')this.onmessage({data});
      };
      if(mode==='late')held.push(send);else queueMicrotask(send);
    }
  }
  const ctx=vm.createContext({Worker:Lane, self:{location:{href:'blob:test'}}, Uint8Array, ArrayBuffer,
    setTimeout: mode==='late' ? (fn:()=>void)=>setTimeout(fn,1) : setTimeout, clearTimeout, console});
  vm.runInContext(code, ctx);
  const heap={
    HEAPU8:new Uint8Array(32),
    _StepGroupAlloc:()=>1, _StepGroupFree:()=>{},
    PrepareStepGroups(){for(let i=0;i<sizes.length;i++){const bytes=new Uint8Array(sizes[i]);bytes[0]=i+1;this.sendStepGroup(i,bytes,.01,.5);}return sizes.length;},
    _AttachStepGroup(id:number,p:number){assert.equal(this.HEAPU8[p],id+1);attached.push(id);return 1;},
    FinishStepGroups(){finished++;return {success:true};},
    DiscardPreparedStep(){discarded++;},
  };
  return {run:()=>ctx.readStepGroups(heap,Uint8Array.of(1),{}), attached, scheduled, held, lanes,
    get discarded(){return discarded;},get finished(){return finished;}};
}

test('complete isolated mesh responses are attached once in source order',async()=>{
  const tx=transaction('ok');assert.deepEqual(await tx.run(),{success:true});
  assert.deepEqual(tx.attached,[0,1,2,3,4,5]);assert.equal(tx.finished,1);assert.equal(tx.discarded,1);
  assert(tx.lanes.every(w=>w.terminated));
});
test('schedules large groups first while publishing original group order', async () => {
  const tx = transaction('ok', [2, 7, 5, 1, 7, 3]);
  assert.deepEqual(await tx.run(), { success: true });
  assert.deepEqual(tx.scheduled, [1, 4, 2, 5, 0, 3]);
  assert.deepEqual(tx.attached, [0, 1, 2, 3, 4, 5]);
});
for(const fault of ['wrong-id','double','lane-error','late'] as const){
  test('discards the partial STEP transaction before publication: '+fault,async()=>{
    const tx=transaction(fault);await assert.rejects(tx.run());tx.held.forEach(f=>f());
    assert.equal(tx.finished,0);assert.deepEqual(tx.attached,[]);assert.equal(tx.discarded,1);assert(tx.lanes.every(w=>w.terminated));
    assert.deepEqual(await transaction('ok').run(),{success:true});
  });
}

test('indexed STEP finalization and packed display preserve complete canonical output', () => {
  const cad = require('../webview-src/scripts/cad-parsers.ts');
  for (const shift of [0, -13.1, 1e17]) {
    const positions = [0,0,0, 0,1.3,0, 1.7,-1.1,0, 1.7,-1.1,.4]
      .map((v, i) => i % 3 === 0 ? v + shift : v);
    const triangles = [[0,1,2], [1,2,3], [3,3,3]];
    const meshes = [0, 1].map(() => ({
      attributes: { position: { array: positions } },
      index: { array: triangles.flat() },
      brep_faces: [{first:0,last:0},{first:2,last:2}],
    }));
    const triList = meshes.flatMap((_, part) => triangles.flatMap(tri => [
      ...tri.flatMap(i => positions.slice(i * 3, i * 3 + 3)), part,
    ]));
    const input = () => ({
      mode: '3d', format: 'STEP', parts: [{name:'Left',color:'#003344'}, {name:'Right',color:'#440000'}],
    });
    const baseline = cad.finalizeScene({...input(), triList, triFacesList:[0,-1,1,2,-1,3]});
    const result = cad.finalizeScene({...input(), indexedMeshes:meshes});
    assert.deepEqual(result, baseline, 'bounds, parts, regions, triangles, normals, and metadata');
    baseline.meshData = cad.buildMeshData(baseline);
    result.meshData = cad.buildMeshDataPackedStep(result);
    assert.deepEqual(result.meshData, baseline.meshData, 'GPU fields and ordering at shared and degenerate vertices');
    assert.deepEqual(cad.encodeScene(result), cad.encodeScene(baseline), 'full serialized scene');
  }
});
