import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { requestFixture } from './support/request-fixture.js';
import { RequestExecutors } from '../src/server/requests/executors.js';
import { COMPLETION_CONTRACT, requestCompletion } from '../src/server/requests/completion.js';
import type { Provider } from '../src/server/requests/contract.js';

async function delivered(t: TestContext) {
  const f = requestFixture(t), receipt = await f.submit(), flow = f.service.workflow('documents'), chief = f.actor('chief','chief');
  let row = await flow.register(receipt.request,()=>{});row = await flow.take(row.id,row.sequence,chief);
  row = await flow.artifact(row.id,row.sequence,f.actor('writer','writer'),f.artifact);
  row = await flow.attest(row.id,row.sequence,f.actor('analyst','analyst'),'Sources reviewed');
  row = await flow.attest(row.id,row.sequence,f.actor('editor','editor'),'Formatting reviewed');
  row = await flow.finalPr(row.id,row.sequence,chief);
  (f.provider as Provider).mergePr = async()=>{};
  (f.provider as Provider).closeIssue = async(_binding,issue)=>{const actual=f.provider.issues.find(i=>i.issueId===issue.issueId)!;actual.state='closed';return {...actual};};
  row = await flow.merge(row.id,row.sequence,chief);f.provider.published=true;
  row = await flow.deliver(row.id,row.sequence,chief,{'valid Markdown':'Exact artifact and publication reviewed'});
  const people=[{id:'chief',office:'documents',role:'chief' as const,revoked:false}];
  const api=new RequestExecutors(f.store,[f.binding],()=>flow,()=>people,()=>true,r=>f.authority.receipt(r));
  return {...f,flow,chief,api,people,row};
}

test('complete and subsequent agent/external reads clearly report the verified outcome while retaining technical stopped',async t=>{
  const f=await delivered(t),args={office:'documents',request:f.row.id};
  const pending=await f.service.call('delivery',args,f.caller)as any;
  assert.equal(pending.completion.state,'pending');assert.equal(pending.completion.reason,'TRACKER_NOT_CLOSED');
  const completed=await f.api.call('chief','documents',{operation:'complete',request:f.row.id,sequence:f.row.sequence})as any;
  assert.equal(completed.execution,'stopped');assert.equal(completed.completion.state,'completed');
  assert.equal(completed.completion.reason,'TRACKER_CLOSED_WITH_ATTESTED_DELIVERY');
  assert.match(completed.completion.explanation,/request is completed/);
  const before=f.store.db.serialize();
  const agent=await f.api.call('chief','documents',{operation:'read',request:f.row.id})as any;
  const external=await f.service.call('status',args,f.caller)as any;
  assert.deepEqual(agent.completion,external.completion);assert.equal(agent.completion.state,'completed');
  assert.equal(external.technical,'stopped');assert.equal(external.conformity,'attested-as-of');
  assert.equal((f.store.get(f.row.id)as any).completion,undefined);assert.deepEqual(f.store.db.serialize(),before);
  assert.equal((await f.api.call('chief','documents',{operation:'policy'})as any).completionContract,COMPLETION_CONTRACT);
});

test('cached list entries never claim current completion without an authorized fresh read',async t=>{
  const f=await delivered(t);await f.api.call('chief','documents',{operation:'complete',request:f.row.id,sequence:f.row.sequence});
  const list=await f.api.call('chief','documents',{operation:'list'})as any;
  assert.equal(list.requests[0].completion.state,'uncertain');assert.equal(list.requests[0].completion.reason,'CURRENT_TRACKER_OBSERVATION_REQUIRED');
});

test('technical stopped and manual tracker closure alone never constitute completion',async t=>{
  const f=requestFixture(t),received=await f.submit(),flow=f.service.workflow('documents');let row=await flow.register(received.request,()=>{});
  row=f.store.update(row.id,row.sequence,'stopped-fixture',r=>{r.execution='stopped';});
  assert.equal((await f.service.call('status',{office:'documents',request:row.id},f.caller)as any).completion.state,'pending');
  f.provider.issues[0].state='closed';
  const result=await f.service.call('status',{office:'documents',request:row.id},f.caller)as any;
  assert.equal(result.completion.state,'uncertain');assert.equal(result.completion.reason,'CLOSED_WITHOUT_ATTESTED_DELIVERY');
});

test('external closure after publication needs reconciliation rather than an invented completion',async t=>{
  const f=await delivered(t);f.provider.issues[0].state='closed';
  const result=await f.service.call('status',{office:'documents',request:f.row.id},f.caller)as any;
  assert.equal(result.completion.state,'uncertain');assert.equal(result.completion.reason,'CLOSURE_NOT_RECONCILED');
});

test('reopened or unreachable tracker invalidates a current completion claim without changing stored history',async t=>{
  const f=await delivered(t);await f.api.call('chief','documents',{operation:'complete',request:f.row.id,sequence:f.row.sequence});
  const before=f.store.db.serialize();f.provider.issues[0].state='open';
  let result=await f.api.call('chief','documents',{operation:'read',request:f.row.id})as any;
  assert.equal(result.completion.state,'uncertain');assert.equal(result.completion.reason,'TRACKER_REOPENED');
  f.provider.issue=async()=>{throw Error('offline');};
  result=await f.service.call('status',{office:'documents',request:f.row.id},f.caller)as any;
  assert.equal(result.completion.state,'uncertain');assert.equal(result.completion.reason,'TRACKER_UNAVAILABLE');
  assert.deepEqual(f.store.db.serialize(),before);
});

test('changed artifacts, approvals, policy and runtime errors cannot reuse an old completion proof',async t=>{
  const f=await delivered(t),closed=await f.flow.complete(f.row.id,f.row.sequence,f.chief);
  const current={facts:{...closed.issue!},freshness:'current' as const};
  const changes=[
    (r:typeof closed)=>{r.artifact!.sha='b'.repeat(40);},
    (r:typeof closed)=>{r.delivery!.digest='b'.repeat(64);},
    (r:typeof closed)=>{r.pr!.state='closed';},
    (r:typeof closed)=>{r.revision++;},
    (r:typeof closed)=>{r.delivery!.evidence={};},
    (r:typeof closed)=>{r.approvals=[];},
    (r:typeof closed)=>{r.anomaly='REMOTE_OUTCOME_UNCERTAIN';},
    (r:typeof closed)=>{r.blocked={code:'REVOKED',at:100};},
  ];
  for(const change of changes){const row=structuredClone(closed);change(row);assert.equal(requestCompletion(row,f.binding,current).state,'uncertain');}
  assert.equal(requestCompletion(closed,f.binding,current,'PERSISTENCE_UNAVAILABLE').state,'uncertain');
  f.binding.policy.revision++;assert.equal(requestCompletion(closed,f.binding,current).reason,'POLICY_REVISION_CHANGED');
});

test('completion observation preserves executor revocation and optimistic concurrency checks after awaits',async t=>{
  const f=await delivered(t),original=f.provider.issue.bind(f.provider);
  f.provider.issue=async(...args)=>{f.people[0].revoked=true;return original(...args);};
  await assert.rejects(f.api.call('chief','documents',{operation:'read',request:f.row.id}),/FORBIDDEN/);
  f.people[0].revoked=false;f.provider.issue=async(...args)=>{f.store.update(f.row.id,f.row.sequence,'concurrent',r=>{r.title='new revision';});return original(...args);};
  await assert.rejects(f.api.call('chief','documents',{operation:'read',request:f.row.id}),/REVISION_CONFLICT/);
});

test('shutdown drains the entire completion observation before the ledger can close',async t=>{
  const f=await delivered(t),original=f.provider.issue.bind(f.provider);let release!:()=>void,entered!:()=>void;
  const waiting=new Promise<void>(r=>{entered=r;}),gate=new Promise<void>(r=>{release=r;});
  f.provider.issue=async(...args)=>{entered();await gate;return original(...args);};
  const reading=f.api.call('chief','documents',{operation:'read',request:f.row.id});
  const rejected=assert.rejects(reading,/FORBIDDEN/);await waiting;
  let drained=false;const stopping=f.api.stop().then(()=>{drained=true;});
  await new Promise<void>(r=>setImmediate(r));assert.equal(drained,false);
  release();await rejected;await stopping;assert.equal(drained,true);
});
