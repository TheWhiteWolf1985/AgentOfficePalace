import test from 'node:test';
import assert from 'node:assert/strict';
import { requestFixture } from './support/request-fixture.js';
import { approvedPolicy,policyHash } from '../src/server/requests/policy.js';
import { withRequestEffect,authorizeRequestEffect } from '../src/server/requests/effects.js';
import { RequestForgejo } from '../src/server/requests/forgejo.js';
import { RequestExecutors } from '../src/server/requests/executors.js';
import { handleMcp } from '../bin/office-workers.js';
import { RequestNotifications } from '../src/server/requests/notifications.js';

test('clarification invalidates old approvals and requires tracker registration plus chief adoption',async t=>{
  const f=requestFixture(t),submitted=await f.submit(),flow=f.service.workflow('documents'),chief=f.actor('chief','chief');
  let r=await flow.register(submitted.request,()=>{});r=await flow.take(r.id,r.sequence,chief);
  r=await flow.artifact(r.id,r.sequence,f.actor('writer','writer'),f.artifact);
  for(const [id,role] of [['analyst','analyst'],['editor','editor']] as const)r=await flow.attest(r.id,r.sequence,f.actor(id,role),'Reviewed this revision');
  r=await flow.finalPr(r.id,r.sequence,chief);
  await f.service.call('clarify',{office:'documents',request:r.id,sequence:r.sequence,key:'clarification',text:'Please review this additional context'},f.caller);
  r=f.store.get(r.id)!;assert.equal(r.revision,2);assert.equal(r.approvals.length,0);assert.equal(r.anomaly,'CLARIFICATION_REQUIRES_REVIEW');
  await assert.rejects(flow.deliver(r.id,r.sequence,chief,{'valid Markdown':'old evidence'}),/RECONCILIATION_REQUIRED/);
  await assert.rejects(flow.revise(r.id,r.sequence,chief),/RECONCILIATION_REQUIRED/);
  let notes=0;f.provider.recordNote=async()=>{notes++;};
  const effect=f.store.effects(r.id).find(e=>e.operation==='clarify')!;
  await flow.syncClarification(r.id,effect.id,()=>f.authority.clarification(r,f.alice.grant.id));assert.equal(notes,1);
  const notification=f.store.effects(r.id).find(e=>e.operation==='notify-chief'&&e.state==='prepared')!;
  new RequestNotifications(f.store,f.binding,{ready:()=>false,deliver:()=>false}).deliver(f.store.get(r.id)!,notification,()=>{});
  assert.equal(f.store.get(r.id)!.blocked?.code,'CHIEF_UNAVAILABLE');
  r=f.store.get(r.id)!;r=await flow.revise(r.id,r.sequence,chief);assert.equal(r.execution,'working');assert.equal(r.attempt,2);
  assert.equal(r.blocked,undefined);
  assert.equal(f.provider.prs[0].state,'closed');assert.equal(r.issue!.issueId,1);assert.equal(r.artifact,undefined);
});

test('provider rechecks effect authorization after awaited ownership and cannot write without context',async t=>{
  const f=requestFixture(t);let revoked=false,writes=0;
  const fake=async(_url:any,options:any)=>{
    if(options.method!=='GET')writes++;
    return new Response(JSON.stringify({id:1,private:true,number:1,state:'open'}));
  };
  const provider=new RequestForgejo(f.binding.server,()=>'',async()=>{revoked=true;},fake as any);
  await assert.rejects(provider.createIssue(f.binding,'a'.repeat(36),'test'),/REQUEST_EFFECT_CONTEXT_REQUIRED/);assert.equal(writes,0);
  revoked=false;
  await assert.rejects(withRequestEffect(f.binding,()=>{if(revoked)throw Error('REVOKED');},()=>provider.createIssue(f.binding,'a'.repeat(36),'test')),/REVOKED/);
  assert.equal(writes,0);
});

test('unsupported structured policy obligations are rejected instead of silently ignored',t=>{
  const f=requestFixture(t);(f.binding.policy as any).requiredAnalysts=2;assert.throws(()=>approvedPolicy(f.binding),/UNKNOWN_FIELD/);
});

test('staged revisions reject a changed remote head or an unexpected commit parent',async t=>{
  const f=requestFixture(t),id='00000000-0000-4000-8000-000000000001',file='documents/'+id+'.md',previous={...f.artifact,path:file};
  let changedHead=true,writes=0,body:any;
  const fake=async(url:any,options:any)=>{
    const path=new URL(url).pathname;
    if(options.method!=='GET'){writes++;body=JSON.parse(options.body);return Response.json({commit:{sha:'c'.repeat(40)}});}
    if(path.includes('/branches/'))return Response.json({commit:{id:changedHead?'b'.repeat(40):previous.sha}});
    if(path.includes('/contents/'))return Response.json({sha:'d'.repeat(40)});
    if(path.includes('/git/commits/'))return Response.json({parents:[{sha:'b'.repeat(40)}]});
    return Response.json({id:1,private:true,default_branch:'main'});
  };
  const provider=new RequestForgejo(f.binding.server,()=>'',async()=>{},fake as any);
  const stage=()=>withRequestEffect(f.binding,()=>{},()=>provider.stageArtifact(f.binding,id,1,file,'# Revision',previous));
  await assert.rejects(stage(),/ARTIFACT_CHANGED/);assert.equal(writes,0);
  changedHead=false;await assert.rejects(stage(),/ARTIFACT_CHANGED/);assert.equal(writes,1);
  assert.equal(body.branch,'aop/'+id+'/attempt/1');assert.equal(body.new_branch,undefined);assert.equal(body.sha,'d'.repeat(40));
});

test('a clarification arriving during a provider wait prevents a new write using superseded approvals',async t=>{
  const f=requestFixture(t),submitted=await f.submit(),flow=f.service.workflow('documents'),chief=f.actor('chief','chief');
  let r=await flow.register(submitted.request,()=>{});r=await flow.take(r.id,r.sequence,chief);
  r=await flow.artifact(r.id,r.sequence,f.actor('writer','writer'),f.artifact);
  for(const role of ['analyst','editor'] as const)r=await flow.attest(r.id,r.sequence,f.actor(role,role),'Exact revision reviewed');
  let writes=0;
  f.provider.openPr=async()=>{
    const current=f.store.get(r.id)!;
    await f.service.call('clarify',{office:'documents',request:r.id,sequence:current.sequence,key:'racing-context',text:'Additional context requires review'},f.caller);
    authorizeRequestEffect(f.binding);writes++;throw Error('Must never write');
  };
  await assert.rejects(flow.finalPr(r.id,r.sequence,chief),/REVISION_CONFLICT/);assert.equal(writes,0);
  assert.equal(f.store.get(r.id)!.revision,2);assert.equal(f.store.get(r.id)!.approvals.length,0);
});

test('internal controlled tools expose no repository or connector bypass; peer delegation is request-scoped',async t=>{
  const f=requestFixture(t),submitted=await f.submit(),flow=f.service.workflow('documents');
  let r=await flow.register(submitted.request,()=>{});r=await flow.take(r.id,r.sequence,f.actor('chief','chief'));
  const people=[{id:'chief',office:'documents',role:'chief' as const},{id:'writer',office:'documents',role:'writer' as const,revoked:false}];
  const executions=new RequestExecutors(f.store,[f.binding],office=>f.service.workflow(office),()=>people,()=>true,row=>f.authority.receipt(row));
  await assert.rejects(executions.peer('documents',r.id,'chief','writer'),/NOT_FOUND/);
  await executions.call('chief','documents',{operation:'delegate',request:r.id,sequence:r.sequence,arguments:{worker:'writer'}});
  assert.equal((await executions.peer('documents',r.id,'chief','writer')).officeRequest,r.id);
  people[1].revoked=true;await assert.rejects(executions.peer('documents',r.id,'chief','writer'),/FORBIDDEN/);
  const io={env:{AGENT_OFFICE_HOOK_SOCKET:'fixture',AGENT_OFFICE_CONTROLLED_REQUESTS:'1'},fetch:()=>{throw Error('Unexpected connector call');}};
  const tools=await handleMcp({jsonrpc:'2.0',id:1,method:'tools/list'},io);
  assert.deepEqual(tools.result.tools.map((tool:any)=>tool.name),['list_workers','tell_worker','office_request','list_validators','describe_validator','run_validator']);
  const tell=tools.result.tools[1];assert(tell.inputSchema.required.includes('officeRequest'));
  const rejected=await handleMcp({jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'use_office_tool',arguments:{name:'canva'}}},io);
  assert.equal(rejected.error.code,-32602);
});

test('linking preserves the chosen issue across durable registration and cannot replace another request',async t=>{
  const f=requestFixture(t);f.alice.grant.linkableIssues={documents:[42]};f.provider.issues.push({issueId:42,number:42,state:'open',observedAt:100,repositoryId:1,server:f.binding.server,marker:''});
  Object.assign(f.provider,{recordNote:async()=>{}});
  const result=await f.service.call('link',{office:'documents',title:'Existing issue',criteria:['valid Markdown'],key:'link-42',policyHash:policyHash(f.binding.policy),issue:42},f.caller) as any;
  const r=await f.service.workflow('documents').register(result.request,()=>{});assert.equal(r.issue?.number,42);assert.equal(f.provider.creates,0);
  const second=await f.service.call('link',{office:'documents',title:'Existing issue',criteria:['valid Markdown'],key:'another-key',policyHash:policyHash(f.binding.policy),issue:42},f.caller) as any;
  await assert.rejects(f.service.workflow('documents').register(second.request,()=>{}),/ISSUE_ALREADY_LINKED/);assert.equal(f.provider.creates,0);
});

test('chief notification is durable, waits for availability, never means acceptance and is not blindly repeated',async t=>{
  const f=requestFixture(t),submitted=await f.submit(),flow=f.service.workflow('documents');let row=await flow.register(submitted.request,()=>{});
  let ready=false,sent=0;const notify=new RequestNotifications(f.store,f.binding,{ready:()=>ready,deliver:()=>{sent++;return true;}});
  const effect=()=>f.store.effects(row.id).find(e=>e.operation==='notify-chief')!;
  notify.deliver(row,effect(),()=>f.authority.receipt(row));assert.equal(sent,0);row=f.store.get(row.id)!;assert.equal(row.blocked?.code,'CHIEF_UNAVAILABLE');
  ready=true;notify.deliver(row,effect(),()=>f.authority.receipt(row));row=f.store.get(row.id)!;
  assert.equal(sent,1);assert.equal(row.acceptedBy,undefined);assert.equal(row.execution,'awaiting-chief');assert.equal(row.blocked,undefined);
  notify.deliver(row,effect(),()=>f.authority.receipt(row));assert.equal(sent,1);
  row=await flow.take(row.id,row.sequence,f.actor('chief','chief'));assert.equal(row.acceptedBy,'chief');
  const next=await f.submit({key:'notify-2'});const pending=await flow.register(next.request,()=>{});f.alice.grant.revoked=true;
  assert.throws(()=>notify.deliver(pending,f.store.effects(next.request).find(e=>e.operation==='notify-chief')!,()=>f.authority.receipt(pending)),/UNAUTHORIZED/);
  assert.equal(sent,1);
});

test('executor effects and recovery are FIFO serialized per request without blocking other requests',async t=>{
  const f=requestFixture(t),submitted=await f.submit(),flow=f.service.workflow('documents');let row=await flow.register(submitted.request,()=>{});row=await flow.take(row.id,row.sequence,f.actor('chief','chief'));
  const api=new RequestExecutors(f.store,[f.binding],()=>flow,()=>[{id:'chief',office:'documents',role:'chief'}],()=>true,r=>f.authority.receipt(r));
  const events:string[]=[];let release!:()=>void;const gate=new Promise<void>(r=>release=r);
  const held=api.recover(row.id,async()=>{events.push('recovery-start');await gate;events.push('recovery-end');});
  await new Promise(r=>setImmediate(r));const observe=f.provider.issue.bind(f.provider);f.provider.issue=async(...args)=>{events.push('executor');return observe(...args);};const read=api.call('chief','documents',{operation:'read',request:row.id});
  const next=api.recover(row.id,async()=>{events.push('next-recovery');});await api.recover('unrelated',async()=>{events.push('other');});
  assert.deepEqual(events,['recovery-start','other']);release();await Promise.all([held,read,next]);assert.deepEqual(events,['recovery-start','other','recovery-end','executor','next-recovery']);await api.stop();
});
