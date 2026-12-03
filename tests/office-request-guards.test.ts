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
