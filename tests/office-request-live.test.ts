import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { forgejoRequestFixture } from './support/forgejo-request-fixture.js';
import { ForgejoFence } from '../src/server/requests/fence.js';
import { ForgejoProtection } from '../src/server/requests/protection.js';
import { RequestForgejo } from '../src/server/requests/forgejo.js';
import { RequestStore } from '../src/server/requests/store.js';
import { machineGrant } from '../src/server/requests/security.js';
import { documentationPolicy,policyHash } from '../src/server/requests/policy.js';
import { officeWorkers } from '../src/server/hooks/office-workers.js';
import { startRequestRuntime,prepareRequestGuards } from '../src/server/requests/runtime.js';

const sdk=new URL('../bin/office-ingress/node_modules/@modelcontextprotocol/sdk/dist/esm/',import.meta.url);
const {Client}=await import(new URL('client/index.js',sdk).href);
const {StreamableHTTPClientTransport}=await import(new URL('client/streamableHttp.js',sdk).href);
const {startAdapter}=await import('../bin/office-ingress/server.mjs');

test('real Forgejo vertical: ten deterministic executors, authenticated hooks, MCP, rework and verified publication',{
  skip:!process.env.AOP_REQUEST_TEST_FORGEJO_ADMIN,timeout:360_000},async()=>{
  const f=await forgejoRequestFixture(),dir=mkdtempSync(path.join(tmpdir(),'office-vertical-'));
  const instance='00000000-0000-4000-8000-000000000003',identity={server:f.server,repository:f.full,login:f.controller.login,token:()=>f.controllerToken,ca:process.env.NODE_EXTRA_CA_CERTS};
  const fence=new ForgejoFence(path.join(dir,'lease'),identity,instance,f.repo.id,1);
  const binding={id:'documents',name:'Synthetic documentation',chief:'chief',provider:'forgejo' as const,server:f.server,repositoryId:f.repo.id,
    repository:f.full,owner:{instance,generation:1},policy:documentationPolicy()};
  const a=machineGrant(instance,'requester-a',['documents'],['discover','read','submit','clarify']);
  const b=machineGrant(instance,'requester-b',['documents'],['discover','read']);const grants=[a.grant,b.grant];
  const protection=new ForgejoProtection(f.server,()=>f.auditToken,f.controller.login,f.owner.login);
  const provider=new RequestForgejo(f.server,()=>f.controllerToken,async binding=>{await protection.assert(binding);await fence.assert();});
  const roles=['chief','writer','writer','writer','analyst','analyst','analyst','editor','editor','editor'] as const;
  const people=roles.map((role,i)=>({id:i?'executor-'+i:'chief',office:'documents',role,revoked:false}));
  const config=path.join(dir,'configuration.json'),grantsFile=path.join(dir,'grants.json'),identities=path.join(dir,'executors.json');
  const write=(file:string,value:unknown)=>writeFileSync(file,typeof value==='string'?value:JSON.stringify(value),{mode:0o600});
  write(grantsFile,grants);write(identities,people);write(path.join(dir,'tracker-token'),f.controllerToken);write(path.join(dir,'audit-token'),f.auditToken);
  write(config,{version:1,mode:'controlled',instance,server:f.server,offices:[binding],grantsFile,executionFile:identities,
    trackerTokenFile:path.join(dir,'tracker-token'),auditTokenFile:path.join(dir,'audit-token'),controllerLogin:f.controller.login,administrativeOwner:f.owner.login,caFile:process.env.NODE_EXTRA_CA_CERTS});
  const previous=process.env.AGENT_OFFICE_REQUESTS_CONFIG;let releaseGuard=()=>{},runtime:Awaited<ReturnType<typeof startRequestRuntime>>,store:RequestStore|undefined;
  const ctx:any={cfg:{dataDir:dir},workerFloor:(id:string)=>people.some(p=>p.id===id)?{
    id:'documents',workers:{authenticate:(worker:string,token:string)=>token==='synthetic-'+worker?{id:worker,runtime:'docker',kind:'agent'}:undefined}
  }:undefined};
  let hook:http.Server|undefined,adapter:http.Server|undefined,client:any;
  try {
    await fence.provision();await f.protect(f.controller.login);process.env.AGENT_OFFICE_REQUESTS_CONFIG=config;
    releaseGuard=prepareRequestGuards(dir,[{id:binding.id,dir:path.join(dir,'workspace'),repo:f.full,forgejoId:f.repo.id}]);
    runtime=await startRequestRuntime(dir,()=>true,(id,office)=>office==='documents'&&people.some(p=>p.id===id),()=>true,{ready:()=>false,deliver:()=>{throw Error('No LLM allowed');}});
    assert(runtime);ctx.requestServices=runtime;const service=runtime.service;
    store=new RequestStore(path.join(dir,'requests/operations.sqlite3'),instance,true);const ledger=store;
    const waitRow=async(id:string,predicate:(row:any)=>boolean)=>{
      for(let i=0;i<300;i++){const row=ledger.get(id);if(row&&predicate(row))return row;await new Promise(r=>setTimeout(r,100));}
      throw Error('Runtime outbox did not reach expected state');
    };
    adapter=startAdapter({socket:runtime.socket,port:0});await new Promise<void>(r=>adapter!.once('listening',r));
    client=new Client({name:'synthetic-requester',version:'1'},{capabilities:{}});
    await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:'+(adapter!.address() as any).port+'/mcp'),{
      requestInit:{headers:{Authorization:'Bearer '+a.token,'X-AOP-Instance':instance,'X-AOP-Contract':'1'}}}));
    assert.equal((await client.listTools()).tools.length,8);
    const submit={office:'documents',title:'Fictional VM documentation',criteria:['valid Markdown','fiction explicitly declared'],key:'live-1',policyHash:policyHash(binding.policy)};
    const received=(await client.callTool({name:'office_submit',arguments:submit})).structuredContent;
    assert.equal(received.receipt,'received');assert.equal(received.intake,'not-yet-taken');
    assert.equal((await client.callTool({name:'office_submit',arguments:submit})).structuredContent.request,received.request);
    let row=await waitRow(received.request,r=>!!r.issue);const originalIssue=row.issue!.issueId;
    await assert.rejects(service.call('status',{office:'documents',request:row.id},{token:b.token,instance,contract:'1'}),/NOT_FOUND/);
    hook=http.createServer((req,res)=>void officeWorkers(ctx as any,req,res,new URL(req.url!,'http://127.0.0.1'),true));
    const hookSocket=path.join(dir,'hooks.sock');await new Promise<void>(r=>hook!.listen(hookSocket,r));
    async function command(worker:string,operation:string,args:object={},status=200) {
      const current=ledger.get(row.id)!;
      return new Promise<any>((resolve,reject)=>{
        const request=http.request({socketPath:hookSocket,path:'/office/workers/requests?worker='+worker,method:'POST',
          headers:{Authorization:'Bearer synthetic-'+worker,'Content-Type':'application/json'}},response=>{
          let s='';response.on('data',c=>s+=c);response.on('end',()=>{try{assert.equal(response.statusCode,status,operation+': '+s);resolve(JSON.parse(s));}catch(e){reject(e);}});
        });request.on('error',reject);request.end(JSON.stringify({operation,request:row.id,sequence:current.sequence,arguments:args}));
      });
    }
    await command('executor-1','take',{},404);row=await command('chief','take');
    await client.callTool({name:'office_clarify',arguments:{office:'documents',request:row.id,sequence:row.sequence,key:'live-context',text:'Keep this example explicitly fictional.'}});
    row=ledger.get(row.id)!;assert.equal(row.revision,2);assert.equal(row.anomaly,'CLARIFICATION_REQUIRES_REVIEW');
    await waitRow(row.id,r=>ledger.effects(r.id).filter(e=>e.operation==='clarify').every(e=>e.state==='done'));
    row=await command('chief','revise');
    for(const person of people.slice(1))row=await command('chief','delegate',{worker:person.id});
    // Every actor reads through its authenticated hook. No LLM is called or impersonated.
    for(const person of people)assert.equal((await command(person.id,'read')).id,row.id);
    row=await command('executor-1','stage',{file:'documents/'+row.id+'.md',content:'# Fictional VM\n\nThis is a fictional example, not a real machine.\n'});
    const firstArtifact=row.artifact!.sha;
    row=await command('executor-4','attest',{evidence:'First draft checked before revision.'});
    row=await command('executor-2','stage',{file:'documents/'+row.id+'.md',content:'# Fictional VM\n\nA second author revised this fictional example before the PR.\n'});
    assert.notEqual(row.artifact!.sha,firstArtifact);assert.equal(row.approvals.length,0);assert.equal(row.attempt,2);
    const revised=await f.api('/repos/'+f.full+'/git/commits/'+row.artifact!.sha);assert.equal(revised.parents[0].sha,firstArtifact);
    await command('chief','final-pr',{},409);
    await command('executor-2','final-pr',{},403);
    for(const person of people.slice(4))row=await command(person.id,'attest',{evidence:'Deterministic fixture attests this exact synthetic revision.'});
    row=await command('chief','final-pr');const rejected=row.pr!.id;
    row=await command('chief','reject');assert.equal(row.issue!.issueId,originalIssue);assert.equal(row.attempt,3);assert.equal(row.approvals.length,0);
    assert.equal((await f.api('/repos/'+f.full+'/pulls/'+rejected)).state,'closed');
    row=await command('executor-3','stage',{file:'documents/'+row.id+'.md',content:'# Fictional VM\n\nRevised fictional example. No real infrastructure is described.\n'});
    for(const person of people.slice(4))row=await command(person.id,'attest',{evidence:'New revision independently attested by synthetic executor.'});
    row=await command('chief','final-pr');assert.notEqual(row.pr!.id,rejected);
    await command('chief','deliver',{evidence:{'valid Markdown':'Fixture review','fiction explicitly declared':'Fixture review'}},409);
    row=await command('chief','merge');row=await command('chief','deliver',{evidence:{'valid Markdown':'Header and prose at exact SHA','fiction explicitly declared':'First paragraph explicitly fictional'}});
    assert.equal(row.delivery!.sha,row.artifact!.sha);assert.equal(row.completion.state,'pending');
    row=await command('chief','complete');assert.equal(row.issue!.state,'closed');assert.equal(row.execution,'stopped');assert.equal(row.completion.state,'completed');
    const completedRead=await command('chief','read');assert.equal(completedRead.completion.state,'completed');
    assert.equal((await f.api('/repos/'+f.full+'/issues/'+row.issue!.number)).state,'closed');
    const delivery=(await client.callTool({name:'office_delivery',arguments:{office:'documents',request:row.id}})).structuredContent;
    assert.equal(delivery.tracker.state,'closed');assert.equal(delivery.conformity,'attested-as-of');assert.equal(delivery.delivery.sha,row.artifact!.sha);
    assert.equal(delivery.completion.state,'completed');assert.equal(completedRead.completion.reason,delivery.completion.reason);
    assert.equal(completedRead.completion.publicationObservedAt,delivery.completion.publicationObservedAt);
    assert(Number.isFinite(delivery.completion.trackerObservedAt));
    const backup=path.join(dir,'backup.sqlite3');await ledger.backup(backup);const restored=new RequestStore(backup,instance,true);
    assert.equal(restored.get(row.id)?.delivery?.sha,row.delivery!.sha);await provider.auditLedger(binding,restored);
    const legacy=await f.api('/repos/'+f.full+'/issues','POST',{title:'Fictional legacy request',body:'Synthetic existing issue.'},f.ownerAuth);
    a.grant.linkableIssues={documents:[legacy.number]};write(grantsFile,grants);
    const link=(await client.callTool({name:'office_link',arguments:{...submit,key:'live-link',issue:legacy.number}})).structuredContent;
    const linked=await waitRow(link.request,r=>!!r.issue);assert.equal(linked.issue!.number,legacy.number);
    await provider.auditLedger(binding,ledger);await assert.rejects(provider.auditLedger(binding,restored),/RESTORE_WOULD_FORGET_REQUEST/);restored.close();
    people[1].revoked=true;write(identities,people);await command('executor-1','read',{},403);
    await f.api('/repos/'+f.full+'/issues/'+row.issue!.number,'PATCH',{state:'open'},f.ownerAuth);
    assert.equal((await command('chief','read')).completion.reason,'TRACKER_REOPENED');
    const reopened=(await client.callTool({name:'office_status',arguments:{office:'documents',request:row.id}})).structuredContent;
    assert.equal(reopened.completion.state,'uncertain');assert.equal(reopened.completion.reason,'TRACKER_REOPENED');
    await runtime.stop();await fence.claim();await fence.release(true);
  }finally{
    await client?.close();for(const s of [adapter,hook])if(s)await new Promise<void>(resolve=>s!.close(()=>resolve()));
    await runtime?.stop().catch(()=>{});store?.close();releaseGuard();
    if(previous===undefined)delete process.env.AGENT_OFFICE_REQUESTS_CONFIG;else process.env.AGENT_OFFICE_REQUESTS_CONFIG=previous;
    await f.cleanup();rmSync(dir,{recursive:true,force:true});
  }
});
