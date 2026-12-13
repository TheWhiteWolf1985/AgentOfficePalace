import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { guardOffice,managedOffice,managedDirectory,requireLegacyDirectory,requireLegacyOffice,requireLegacyProvider } from '../src/server/requests/guards.js';
import { gh } from '../src/server/github.js';
import { dispatch } from '../src/server/ws/dispatch.js';
import { repositoryOperation } from '../src/server/worker-repository.js';

test('controlled office blocks legacy GUI/internal/Git/provider mutations, leaves unrelated offices alone',async()=>{
  const root=path.resolve('synthetic-guard-root'),directory=path.join(root,'documents');
  const release=guardOffice(root,'documents',directory,'https://tracker.invalid/','pilot/documents');
  try {
    assert(managedOffice(root,'documents'));assert(managedDirectory(path.join(directory,'.agent-office')));
    assert(!managedOffice(path.join(root,'other-instance'),'documents'));
    assert(!managedDirectory(path.join(root,'documents-other')));
    assert.throws(()=>requireLegacyDirectory(directory),/CONTROLLED_REQUEST_SERVICE_REQUIRED/);
    assert.throws(()=>requireLegacyOffice(root,'documents'),/CONTROLLED_REQUEST_SERVICE_REQUIRED/);
    assert.throws(()=>requireLegacyProvider('https://tracker.invalid','/repos/pilot/documents/pulls/1/merge','POST'));
    for(const endpoint of ['/repos/unrelated/other/../../pilot/documents/issues','/repos/%70ilot/documents/issues','/repos/pilot%252fdocuments/issues'])
      assert.throws(()=>requireLegacyProvider('https://TRACKER.invalid:443/',endpoint,'POST'));
    requireLegacyProvider('https://tracker.invalid','/repos/pilot/documents/issues','GET');
    requireLegacyProvider('https://other.invalid','/repos/pilot/documents/issues','POST');
    requireLegacyProvider('https://tracker.invalid','/repos/pilot/other/issues','POST');
    assert.throws(()=>gh(['pr','merge','1'],directory),/CONTROLLED_REQUEST_SERVICE_REQUIRED/);
    await assert.rejects(repositoryOperation('synthetic',{id:'documents'} as any,{operation:'merge'},root),/CONTROLLED_REQUEST_SERVICE_REQUIRED/);
    let warned=0;
    const ctx={floorOf:()=>({id:'documents'}),cfg:{dataDir:root},warn:()=>warned++};
    for(const t of ['gh.merge','queue.add','worker.spawn'])dispatch(ctx as any,{} as any,{t} as any);
    assert.equal(warned,3);
    const across={...ctx,floorOf:()=>({id:'unmanaged'}),workerFloor:(id:string)=>id==='controlled-worker'?{id:'documents'}:undefined,
      floors:new Map([['documents',{id:'documents'}]])};
    for(const input of [{t:'worker.kill',workerId:'controlled-worker'},{t:'queue.add',targetWorkerId:'controlled-worker'},
      {t:'worker.spawn',repos:['documents']},{t:'changes.commit',repo:'documents'}])dispatch(across as any,{} as any,input as any);
    assert.equal(warned,7);
  }finally{release();}
  assert(!managedOffice(root,'documents'));
});

test('controlled terminals allow observation on the same floor only, never interactive input',()=>{
  const root=path.resolve('guard-terminal');
  const release=guardOffice(root,'documents',root,'https://tracker.invalid','pilot/docs');
  try{
    let warnings=0,detached=0,admin=false;
    const snapshots:any[]=[];
    const floor={id:'documents',workers:{get:()=>({runtime:'docker'}),ownerOf:()=>'owner',
      attach:(_id:string,_cid:string,_name:string,observe:boolean)=>{assert.equal(observe,true);return {data:'history',cols:80,rows:24};},
      detach:()=>{detached++;}}};
    const c:any={id:'c',peer:{name:'me'},accountId:'owner',attached:new Set(),typingAt:new Map()};
    const ctx:any={cfg:{dataDir:root},floorOf:()=>floor,workerFloor:()=>floor,meOf:()=>({admin}),warn:()=>warnings++,sendTo:(_:any,msg:any)=>snapshots.push(msg)};
    const send=(t:string)=>dispatch(ctx,c,{t,workerId:'worker'} as any);
    for(let i=0;i<2;i++){send('worker.attach');send('worker.detach');}
    assert.equal(detached,2);assert.equal(warnings,0);assert.equal(snapshots.length,2);
    assert.deepEqual(snapshots[0],{t:'term.snapshot',workerId:'worker',readOnly:true,data:'history',cols:80,rows:24});
    c.accountId='guest';send('worker.attach');admin=true;send('worker.attach');
    for(const t of ['term.input','term.resize','term.typing','worker.prompt','station.prompt','worker.resume'])send(t);
    ctx.floorOf=()=>({id:'other'});send('worker.attach');
    assert.equal(warnings,8);assert.equal(snapshots.length,3);send('worker.detach');assert.equal(detached,3);
  }finally{release();}
});
