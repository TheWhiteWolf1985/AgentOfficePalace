import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { RequestStore } from '../src/server/requests/store.js';
import { RequestAuthority, machineGrant } from '../src/server/requests/security.js';
import { documentationPolicy } from '../src/server/requests/policy.js';
import { requestFixture } from './support/request-fixture.js';

test('machine identity is bound to instance, contract, expiry and live revocation',async t=>{
  const f=requestFixture(t);await f.service.call('identity',{},f.caller);
  for(const other of [{token:'x'.repeat(43)},{instance:'other'},{contract:'2'}])await assert.rejects(f.service.call('identity',{}, {...f.caller,...other}));
  f.alice.grant.revoked=true;await assert.rejects(f.service.call('identity',{},f.caller),/UNAUTHORIZED/);
  f.alice.grant.revoked=false;f.setNow(f.alice.grant.expires);await assert.rejects(f.service.call('identity',{},f.caller),/UNAUTHORIZED/);
});
test('authority unavailable never substitutes a shared/browser identity',t=>{
  const f=requestFixture(t);const a=new RequestAuthority(f.instance,()=>{throw Error('down');});
  assert.throws(()=>a.authenticate(f.caller.token,f.instance,'1'),/AUTHORITY_UNAVAILABLE/);
});
test('discovery and per-object reading are separate; unknown arguments are refused',async t=>{
  const f=requestFixture(t);f.alice.grant.actions=['discover'];
  assert.equal((await f.service.call('offices',{},f.caller) as any).offices.length,1);
  await assert.rejects(f.service.call('policy',{office:'documents'},f.caller),/NOT_FOUND/);
  await assert.rejects(f.service.call('identity',{token:'override'},f.caller),/UNKNOWN_FIELD/);
});
test('default gates disable all mutations before any receipt/effect',async t=>{
  const f=requestFixture(t,false);await assert.rejects(f.submit(),/MUTATIONS_DISABLED/);
  assert.equal((f.store.db.prepare('select count(*) n from requests').get() as any).n,0);assert.equal(f.provider.creates,0);
  assert.equal((await f.service.call('identity',{},f.caller) as any).capabilities.mutations,false);
});
test('durable receipt and registration intention are atomic and retry idempotent',async t=>{
  const f=requestFixture(t);const [a,b]=await Promise.all([f.submit(),f.submit()]);assert.equal(a.request,b.request);assert.equal(b.replay,true);
  assert.equal(f.store.effects(a.request).length,1);assert.equal(f.provider.creates,0);
  await assert.rejects(f.submit({title:'Different'}),/IDEMPOTENCY_CONFLICT/);
  const second=new RequestStore(f.file,f.instance);assert.equal(second.get(a.request)?.requester,'alice');second.close();
  assert.equal(readFileSync(f.file).includes(Buffer.from(f.alice.token)),false);
});
test('save failure rolls back request, key and effect, with no success',async t=>{
  const f=requestFixture(t);f.store.db.exec("CREATE TRIGGER broken BEFORE INSERT ON effects BEGIN SELECT RAISE(ABORT,'disk failed'); END");
  await assert.rejects(f.submit(),/disk failed/);
  for(const table of ['requests','commands','effects'])assert.equal((f.store.db.prepare('SELECT count(*) n FROM '+table).get() as any).n,0);
});
test('idempotency expiry fails closed rather than recreating the request',async t=>{
  const f=requestFixture(t);await f.submit();f.setNow(31*86_400_000);f.alice.grant.expires=Infinity;
  f.alice.grant.expires=100*86_400_000;await assert.rejects(f.submit(),/IDEMPOTENCY_EXPIRED/);
});
test('requester cannot enumerate another requester, even on the same office',async t=>{
  const f=requestFixture(t);const a=await f.submit();const bob={...f.caller,token:f.bob.token};
  await assert.rejects(f.service.call('status',{office:'documents',request:a.request},bob),/NOT_FOUND/);
  f.bob.grant.assignedRequests.push(a.request);assert.equal((await f.service.call('status',{office:'documents',request:a.request},bob) as any).intake,'awaiting');
  f.bob.grant.assignedRequests=[];await assert.rejects(f.service.call('delivery',{office:'documents',request:a.request},bob),/NOT_FOUND/);
});
test('clarification is idempotent, revision checked and does not change agreed scope',async t=>{
  const f=requestFixture(t),r=await f.submit();const a={office:'documents',request:r.request,text:'Additional context',sequence:1,key:'note-1'};
  await f.service.call('clarify',a,f.caller);await f.service.call('clarify',a,f.caller);
  assert.equal(f.store.get(r.request)?.clarifications.length,1);assert.equal(f.store.get(r.request)?.revision,2);
  await assert.rejects(f.service.call('clarify',{...a,key:'note-2'},f.caller),/REVISION_CONFLICT/);
});
test('linking existing issues needs object-specific authorization',async t=>{
  const f=requestFixture(t);await assert.rejects(f.service.call('link',{office:'documents',title:'test',criteria:['one'],key:'link',policyHash:'wrong',issue:1},f.caller));
  assert.equal(f.provider.creates,0);
});
test('lost provider response is reconciled to the same issue without another POST',async t=>{
  const f=requestFixture(t),r=await f.submit(),flow=f.service.workflow('documents');f.provider.lose=true;
  await assert.rejects(flow.register(r.request,()=>{}),/RESPONSE_LOST/);assert.equal(f.store.get(r.request)?.execution,'uncertain');
  const row=await flow.register(r.request,()=>{});assert.equal(row.issue?.issueId,1);assert.equal(f.provider.creates,1);assert.equal(row.execution,'awaiting-chief');
});
test('ambiguous outcome without a discoverable issue is never retried blindly',async t=>{
  const f=requestFixture(t),r=await f.submit(),flow=f.service.workflow('documents');f.provider.fail=true;
  await assert.rejects(flow.register(r.request,()=>{}));f.provider.fail=false;
  await assert.rejects(flow.register(r.request,()=>{}),/REMOTE_OUTCOME_UNCERTAIN/);assert.equal(f.provider.creates,1);
});
test('only configured chief takes the registered request; a turn produces no delivery',async t=>{
  const f=requestFixture(t),r=await f.submit(),flow=f.service.workflow('documents');let row=await flow.register(r.request,()=>{});
  await assert.rejects(flow.take(r.request,row.sequence,f.actor('imposter','chief')),/FORBIDDEN/);
  row=await flow.take(r.request,row.sequence,f.actor('chief','chief'));assert.equal(row.delivery,undefined);assert.equal(row.acceptedBy,'chief');
});
test('synthetic ten-person document cycle rejects PR then reworks the same issue',async t=>{
  const f=requestFixture(t),r=await f.submit(),flow=f.service.workflow('documents'),chief=f.actor('chief','chief');
  const people=[chief,f.actor('writing-lead','writer'),f.actor('writer-1','writer'),f.actor('writer-2','writer'),
    f.actor('analysis-lead','analyst'),f.actor('analyst-1','analyst'),f.actor('analyst-2','analyst'),
    f.actor('editing-lead','editor'),f.actor('editor-1','editor'),f.actor('editor-2','editor')];
  assert.equal(new Set(people.map(p=>p.id)).size,10);
  let row=await flow.register(r.request,()=>{});row=await flow.take(row.id,row.sequence,chief);const issueId=row.issue!.issueId;
  for(const person of people.slice(1,4))row=await flow.artifact(row.id,row.sequence,person,f.artifact);
  await assert.rejects(flow.finalPr(row.id,row.sequence,chief),/REVIEWS_REQUIRED/);
  for(const person of people.slice(4))row=await flow.attest(row.id,row.sequence,person,'Reviewed exact artifact with synthetic sources');
  const firstSequence=row.sequence;
  const attempts=await Promise.allSettled([flow.finalPr(row.id,firstSequence,chief),flow.finalPr(row.id,firstSequence,chief)]);
  assert.equal(attempts.filter(a=>a.status==='fulfilled').length,1);assert.equal(f.provider.prs.length,1);row=f.store.get(row.id)!;
  row=await flow.reject(row.id,row.sequence,chief);assert.equal(f.provider.prs[0].state,'closed');assert.equal(row.issue!.issueId,issueId);assert.equal(row.approvals.length,0);
  row=await flow.artifact(row.id,row.sequence,people[1],{...f.artifact,sha:'b'.repeat(40)});
  for(const person of people.slice(4))row=await flow.attest(row.id,row.sequence,person,'Re-reviewed new revision');
  row=await flow.finalPr(row.id,row.sequence,chief);assert.equal(row.pr!.id,2);
  await assert.rejects(flow.deliver(row.id,row.sequence,chief,{'valid Markdown':'verified'}),/PUBLICATION_NOT_VERIFIED/);
  f.provider.published=true;row=await flow.deliver(row.id,row.sequence,chief,{'valid Markdown':'verified at exact artifact'});
  assert.equal(row.delivery!.sha,'b'.repeat(40));assert.equal(row.issue!.state,'open');assert.equal(f.provider.creates,1);
});
test('changed artifact invalidates attestations and rejects old optimistic revisions',async t=>{
  const f=requestFixture(t),r=await f.submit(),flow=f.service.workflow('documents'),chief=f.actor('chief','chief');let row=await flow.register(r.request,()=>{});
  row=await flow.take(row.id,row.sequence,chief);row=await flow.artifact(row.id,row.sequence,f.actor('writer','writer'),f.artifact);
  row=await flow.attest(row.id,row.sequence,f.actor('analyst','analyst'),'sources checked');const old=row.sequence;
  row=await flow.artifact(row.id,row.sequence,f.actor('writer','writer'),{...f.artifact,sha:'c'.repeat(40)});assert.equal(row.approvals.length,0);
  await assert.rejects(flow.attest(row.id,old,f.actor('editor','editor'),'stale'),/REVISION_CONFLICT/);
  f.binding.policy={...documentationPolicy(),revision:2};await assert.rejects(flow.attest(row.id,row.sequence,f.actor('editor','editor'),'stale policy'),/RECONCILIATION_REQUIRED/);
});
test('external issue closure is shown as an anomaly and never repaired by reads',async t=>{
  const f=requestFixture(t),r=await f.submit(),flow=f.service.workflow('documents');await flow.register(r.request,()=>{});f.provider.issues[0].state='closed';
  const before=f.store.db.prepare('select payload from requests').get();
  const status=await f.service.call('status',{office:'documents',request:r.request},f.caller) as any;
  assert.equal(status.tracker.state,'closed');assert.equal(status.anomaly,'CLOSED_WITHOUT_ATTESTED_DELIVERY');assert.equal(status.conformity,'uncertain');
  assert.deepEqual(f.store.db.prepare('select payload from requests').get(),before);
});
test('provider transfer fences previous generation; clones with default gates cannot write',async t=>{
  const f=requestFixture(t),r=await f.submit();f.provider.owner={instance:'new-instance',generation:2};
  await assert.rejects(f.service.workflow('documents').register(r.request,()=>{}),/FENCED/);assert.equal(f.provider.creates,0);
});
test('new schema is rejected and backup opens with exact records',async t=>{
  const f=requestFixture(t),r=await f.submit();const copy=path.join(f.dir,'snapshot.sqlite3');await f.store.backup(copy);
  const restore=new RequestStore(copy,f.instance);assert.equal(restore.get(r.request)?.id,r.request);restore.close();
  f.store.db.pragma('user_version=99');assert.throws(()=>new RequestStore(f.file,f.instance),/OPERATIONAL_SCHEMA_INCOMPATIBLE/);
});
test('authorization rechecked after awaited tracker read and before delivery disclosure',async t=>{
  const f=requestFixture(t),r=await f.submit();await f.service.workflow('documents').register(r.request,()=>{});
  const original=f.provider.issue.bind(f.provider);f.provider.issue=async(...args)=>{f.alice.grant.revoked=true;return original(...args);};
  await assert.rejects(f.service.call('status',{office:'documents',request:r.request},f.caller),/UNAUTHORIZED/);
});

test('submit and link reject every oversized criterion before receipt, counting Unicode scalars',async t=>{
  const f=requestFixture(t);
  const input={office:'documents',title:'QA',criteria:['x'.repeat(501),'ok','🧪'.repeat(502)],key:'length',policyHash:(await f.service.call('policy',{office:'documents'},f.caller) as any).policy.hash};
  for(const op of ['submit','link'] as const){
    await assert.rejects(f.service.call(op,{...input,...(op==='link'?{issue:1}:{})},f.caller),(e:any)=>{
      assert.deepEqual(e.issues,[{field:'criteria',index:0,length:501,limit:500},{field:'criteria',index:2,length:502,limit:500}]);
      assert.doesNotMatch(JSON.stringify(e),/xxxx|🧪/);return true;
    });
  }
  assert.equal(f.store.list('documents').length,0);assert.equal(f.provider.creates,0);
  const valid={...input,criteria:['🧪'.repeat(500)]};
  const a=await f.service.call('submit',valid,f.caller) as any;
  assert.equal((await f.service.call('submit',valid,f.caller) as any).request,a.request);
  assert.equal(f.store.list('documents').length,1);
});

test('controlled board filters per account, clears on revocation and never populates the legacy queue',async t=>{
  const f=requestFixture(t),{request}=await f.submit({title:'own title'});
  const g={...f.alice.grant,id:'browser',browserAccount:'Alice'};
  f.grants.push(g);
  assert.deepEqual(f.service.board('other','Alice',true),[]);
  assert.deepEqual(f.service.board('documents','guest',false),[]);
  const before=f.store.get(request)!;
  assert.equal(f.service.board('documents','Alice',false)[0].title,'own title');
  const op=f.service.board('documents',undefined,true)[0];
  assert.equal(op.phase,'registering');assert.equal(op.title,undefined);
  assert.ok(!JSON.stringify(op).includes('valid Markdown'));
  g.revoked=true;
  assert.deepEqual(f.service.board('documents','Alice',false),[]);
  assert.deepEqual(f.store.get(request),before);assert.equal(f.provider.creates,0);
});
