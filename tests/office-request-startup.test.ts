import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,writeFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { forgejoRequestFixture } from './support/forgejo-request-fixture.js';
import { ForgejoFence } from '../src/server/requests/fence.js';
import { documentationPolicy,policyHash } from '../src/server/requests/policy.js';
import { machineGrant } from '../src/server/requests/security.js';
import { RequestStore } from '../src/server/requests/store.js';
import { startRequestRuntime,prepareRequestGuards } from '../src/server/requests/runtime.js';

test('real controlled runtime: private configuration, organization audit, outbox, unavailable chief, revocation and graceful restart',{
  skip:!process.env.AOP_REQUEST_TEST_FORGEJO_ADMIN,timeout:180_000},async()=>{
  const f=await forgejoRequestFixture('organization'),dir=mkdtempSync(path.join(tmpdir(),'office-startup-'));
  const instance='00000000-0000-4000-8000-000000000004';
  const fence=new ForgejoFence(path.join(dir,'provision'),{server:f.server,repository:f.full,login:f.controller.login,token:()=>f.controllerToken,ca:process.env.NODE_EXTRA_CA_CERTS},instance,f.repo.id,1);
  const binding={id:'documents',name:'Synthetic documentation',chief:'chief',provider:'forgejo' as const,server:f.server,repositoryId:f.repo.id,
    repository:f.full,owner:{instance,generation:1},policy:documentationPolicy()};
  const grant=machineGrant(instance,'synthetic-requester',['documents'],['discover','read','submit','clarify']);
  const config=path.join(dir,'configuration.json'),grants=path.join(dir,'grants.json'),token=path.join(dir,'tracker-token'),audit=path.join(dir,'audit-token'),identities=path.join(dir,'executors.json');
  const write=(file:string,value:unknown)=>writeFileSync(file,typeof value==='string'?value:JSON.stringify(value),{mode:0o600});
  write(grants,[grant.grant]);write(token,f.controllerToken);write(audit,f.auditToken);write(identities,[{id:'chief',office:'documents',role:'chief'},{id:'writer',office:'documents',role:'writer'}]);
  write(config,{version:1,mode:'controlled',instance,server:f.server,offices:[binding],grantsFile:grants,trackerTokenFile:token,auditTokenFile:audit,
    controllerLogin:f.controller.login,administrativeOwner:f.organization,organizationAudit:{auditor:f.owner.login,owners:[f.owner.login]},executionFile:identities,caFile:process.env.NODE_EXTRA_CA_CERTS});
  const before=process.env.AGENT_OFFICE_REQUESTS_CONFIG;let release:()=>void=()=>{},runtime:Awaited<ReturnType<typeof startRequestRuntime>>,observer:RequestStore|undefined;
  try{
    await fence.provision();await f.protect(f.controller.login);process.env.AGENT_OFFICE_REQUESTS_CONFIG=config;
    release=prepareRequestGuards(dir,[{id:binding.id,dir:path.join(dir,'workspace'),repo:f.full,forgejoId:f.repo.id}]);
    runtime=await startRequestRuntime(dir,()=>true,(id,office)=>office==='documents'&&['chief','writer'].includes(id),()=>true,{ready:()=>false,deliver:()=>{throw Error('No LLM allowed');}});
    assert(runtime);observer=new RequestStore(path.join(dir,'requests/operations.sqlite3'),instance,true);
    const caller={token:grant.token,instance,contract:'1'};
    const received=await runtime.service.call('submit',{office:'documents',title:'Synthetic startup',criteria:['fiction only'],key:'startup-1',policyHash:policyHash(binding.policy)},caller) as any;
    let row=observer.get(received.request)!;
    for(let i=0;i<150&&(!row.issue||!row.blocked);i++){await new Promise(r=>setTimeout(r,100));row=observer.get(received.request)!;}
    assert.equal(row.execution,'awaiting-chief');assert.equal(row.blocked?.code,'CHIEF_UNAVAILABLE');assert.equal(row.acceptedBy,undefined);
    await runtime.executors!.call('chief','documents',{operation:'take',request:row.id,sequence:row.sequence});row=observer.get(row.id)!;assert.equal(row.acceptedBy,'chief');
    grant.grant.revoked=true;write(grants,[grant.grant]);
    await assert.rejects(runtime.executors!.call('chief','documents',{operation:'delegate',request:row.id,sequence:row.sequence,arguments:{worker:'writer'}}),/FORBIDDEN/);
    await assert.rejects(runtime.service.call('identity',{},caller),/UNAUTHORIZED/);
    await runtime.stop();await runtime.stop();await fence.claim();await fence.release(true);
  }finally{
    await runtime?.stop().catch(()=>{});observer?.close();release();
    if(before===undefined)delete process.env.AGENT_OFFICE_REQUESTS_CONFIG;else process.env.AGENT_OFFICE_REQUESTS_CONFIG=before;
    await f.cleanup();rmSync(dir,{recursive:true,force:true});
  }
});
