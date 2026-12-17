import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DocumentWorkflow } from '../src/server/requests/document-workflow.js';
import { DocumentBlobs } from '../src/server/requests/document-blobs.js';
import { SshPublisher } from '../src/server/requests/publisher.js';
import { DocumentProvider } from '../src/server/requests/document-provider.js';
import { changeDigest } from '../src/server/requests/changes.js';
import { canonical,fingerprint } from '../src/server/requests/security.js';
import { policyHash } from '../src/server/requests/policy.js';
import { requestCompletion } from '../src/server/requests/completion.js';
import { requestFixture } from './support/request-fixture.js';
import type { RequestRow } from '../src/server/requests/contract.js';
import {RequestError} from '../src/server/requests/contract.js';
import path from 'node:path';
import {readdirSync} from 'node:fs';
import {OfficeRequests} from '../src/server/requests/service.js';
import {OPEN_TEST_GATES} from './support/request-fixture.js';
import {RequestExecutors} from '../src/server/requests/executors.js';
import {RequestNotifications,queueChiefReview} from '../src/server/requests/notifications.js';
import {RequestStore} from '../src/server/requests/store.js';
import {deliveryEvidence,deliveryContract} from '../src/server/requests/delivery-contract.js';
import {refusal} from '../bin/office-workers.js';
import {chiefGuidance} from '../src/server/requests/chief-guidance.js';

/** State-machine doubles only; live provider/protection/SSH qualification is separate. */
function fixture(t:any){
  const f=requestFixture(t),base='a'.repeat(40),sha='b'.repeat(40),merge='c'.repeat(40);let merged=false,broken=false,published=false;
  f.binding.policy.publication='verified-git-target';f.binding.policy.documentation={version:1,target:'synthetic',allowed:['pages/','indexes/'],protected:['pages/private/'],sources:['sources/'],reviewers:{writing:2,analysis:2,editing:2},maxFiles:32,maxFileBytes:1048576,maxTotalBytes:4194304};
  const p=f.binding.policy.documentation;
  const provider={assertOwner:f.provider.assertOwner.bind(f.provider),findIssue:f.provider.findIssue.bind(f.provider),createIssue:f.provider.createIssue.bind(f.provider),issue:f.provider.issue.bind(f.provider),
    recordNote:async()=>{},branch:async()=>'main',head:async()=>merged?merge:base,closePr:f.provider.closePr.bind(f.provider),
    git:{stage:async(_b:any,_id:any,_attempt:any,_base:any,_branch:any,files:any,content:any,author:any)=>{for(const file of files)assert.equal(fingerprint(content(file.after).toString('utf8')),file.after);const digest=changeDigest(base,files);return {version:1,base,sha:digest.slice(0,40),digest,files,author};}},
    openBy:async(_b:any,worker:string,s:string)=>({...await f.provider.openPr(f.binding,s,''),openedBy:worker,creator:worker+'-forgejo'}),
    approveBy:async()=>7,mergeBy:async()=>{merged=true;return merge;},closeBy:async(_b:any,row:RequestRow)=>{const issue=row.issue!;f.provider.issues.find(i=>i.number===issue.number)!.state='closed';return {...issue,state:'closed'};}
  } as unknown as DocumentProvider;
  let savedReceipt:any;
  const publisher=new SshPublisher({id:'synthetic',host:'target.invalid',user:'publisher',port:22,keyFile:'/private/key',knownHostsFile:'/private/known',remote:'https://forgejo.invalid/test/documents.git',branch:'main'},async(command:any)=>{
    if(command.operation==='inspect')return {version:1,target:'synthetic',instance:f.instance,office:f.binding.id,repositoryId:1,remote:'https://forgejo.invalid/test/documents.git',branch:'main',exclusive:'dedicated-owner',head:merged&&published?merge:base,
      scopeDigest:fingerprint(canonical({allowed:p.allowed,protected:p.protected,maxFiles:p.maxFiles,maxFileBytes:p.maxFileBytes,maxTotalBytes:p.maxTotalBytes}))};
    if(broken)throw Error('TARGET_UNAVAILABLE');const j=command.job;if(command.operation==='verify')assert.equal(published,true);published=true;
    const body={version:1,target:j.target,request:j.request,revision:j.revision,attempt:j.attempt,base:j.base,merge:j.merge,changeSet:j.changeSet,files:j.files.map((file:any)=>({path:file.path,sha256:file.after})),verifiedAt:Date.now()};savedReceipt??={...body,digest:fingerprint(canonical(body))};return savedReceipt;
  });
  const blobs=new DocumentBlobs(path.join(f.dir,'blobs')),flow=new DocumentWorkflow(f.store,provider,f.binding,f.instance,blobs,publisher);
  const actor=(id:string)=>f.actor(id,id==='chief'?'chief':id.startsWith('writer')?'writer':id.startsWith('analyst')?'analyst':'editor');
  return {...f,base,sha,merge,flow,actor,blobs,publisher,setBroken:(v:boolean)=>broken=v,providerV2:provider};
}

test('only an explicitly approved validator refresh can reset a blocked draft without another clarification',async t=>{
  const f=fixture(t),office=f.binding.id;
  const previous=policyHash(f.binding.policy);
  const {request:id}=await f.submit({policyHash:previous,criteria:['Documenta: Le pale sono di colore blu.']});
  await f.flow.register(id,()=>{});
  const chief=f.actor('chief');
  const taken=await f.flow.take(id,f.store.get(id)!.sequence,chief);
  const old=f.store.update(id,taken.sequence,'test-draft',row=>{
    row.changes={version:1,base:f.base,sha:f.sha,digest:'2'.repeat(64),files:[],author:'writer-1'};
    row.approvals=[{actor:'writer-1',sha:f.sha,revision:1,policyHash:previous,stage:'writing',evidence:'prior'}];
  });
  const digest='9'.repeat(64);
  f.binding.policy.documentation!.validation={id:'fixture',digest};
  f.binding.policy.revision++;
  const target=policyHash(f.binding.policy);
  const selector={mode:'validator-refresh' as const,request:id,previous,target,revision:1,sequence:old.sequence+1};
  const flow=new DocumentWorkflow(f.store,f.providerV2,f.binding,f.instance,f.blobs,f.publisher,Date.now,
    {digest} as DocumentValidator,()=>[selector]);
  await assert.rejects(flow.refreshBase(id,old.sequence,chief),/VALIDATOR_REFRESH_NOT_AUTHORIZED/);
  selector.sequence=old.sequence;
  await assert.rejects(flow.refreshBase(id,old.sequence,f.actor('writer-1')),/FORBIDDEN/);
  assert.equal(flow.validatorRefreshReady(old),true);
  assert.equal(flow.validatorRefreshReady({...old,sequence:old.sequence+1}),false);
  const updated=await flow.refreshBase(id,old.sequence,chief);
  assert.equal(flow.validatorRefreshReady(updated),false);
  assert.equal(updated.office,office);assert.equal(updated.issue!.issueId,old.issue!.issueId);
  assert.equal(updated.id,id);assert.equal(updated.acceptedBy,'chief');assert.equal(updated.policyHash,target);
  assert.deepEqual(updated.approvals,[]);assert.equal(updated.changes,undefined);assert.equal(updated.attempt,2);
  assert.equal(updated.clarifications.length,0);
  assert.equal(flow.declarationChoices(updated)[0].quote,'Le pale sono di colore blu.');
});

test('one clarification after intake guides the chief to revise once using a fresh read on the same issue',async t=>{
  const f=fixture(t),office=f.binding.id,{request:id}=await f.submit({policyHash:policyHash(f.binding.policy)});
  const team=[{id:'chief',role:'chief',office},{id:'writer-1',role:'writer',office}] as const;
  const api=new RequestExecutors(f.store,[f.binding],()=>f.flow,()=>[...team],()=>true,r=>f.authority.receipt(r));
  const read=(worker='chief')=>api.call(worker,office,{request:id,operation:'read'}) as Promise<any>;
  const prompts:string[]=[];
  const notify=new RequestNotifications(f.store,f.binding,{ready:()=>true,deliver:(_,prompt)=>{prompts.push(prompt);return true;}});
  const before=await f.flow.register(id,()=>{});
  assert.match((await read()).chiefGuidance,/Use take once/);
  const command=(operation:string,sequence:number,args={})=>api.call('chief',office,{operation,request:id,sequence,arguments:args});
  await command('take',before.sequence);
  await command('delegate',(await read()).sequence,{worker:'writer-1'});
  assert.equal((await read('writer-1')).chiefGuidance,undefined);
  const current=await read();
  assert.match(current.chiefGuidance,/Continue the current phase/);
  await f.service.call('clarify',{office,request:id,text:'Use the three permanent colleagues.',sequence:current.sequence,key:'organization'},f.caller);
  const note=f.store.effects(id).find(e=>e.operation==='clarify')!;
  assert.doesNotMatch((await read()).chiefGuidance,/operation="revise"/);
  await f.flow.syncClarification(id,note.id,()=>{});
  const effect=f.store.effects(id).find(e=>e.operation==='notify-chief'&&e.state==='prepared')!;
  const original=f.store.get(id)!;
  notify.deliver(original,effect,()=>{});
  const next=await read();
  assert.equal(prompts.length,1);assert.ok(prompts[0].includes(next.chiefGuidance));
  assert.match(next.chiefGuidance,/Never call take again.*operation="revise".*arguments=\{\}/);
  assert.ok(next.sequence>original.sequence);
  await assert.rejects(command('revise',original.sequence),/REVISION_CONFLICT/);
  await assert.rejects(read('writer-1'),/NOT_FOUND/);
  await command('revise',(await read()).sequence);
  const after=await read();
  assert.equal(after.issue.issueId,before.issue!.issueId);assert.equal(after.revision,2);
  assert.equal(after.execution,'working');assert.equal(after.attempt,2);assert.equal(after.anomaly,undefined);
  assert.doesNotMatch(after.chiefGuidance,/operation="revise"/);
  await assert.rejects(command('revise',after.sequence),/REVISION_NOT_READY/);
  assert.equal(f.store.get(id)!.attempt,2);
});

test('clarifications before acceptance supersede stale alerts and require paging before a single take',async t=>{
  const f=fixture(t),office=f.binding.id,{request:id}=await f.submit({policyHash:policyHash(f.binding.policy)});
  const original=await f.flow.register(id,()=>{});
  const api=new RequestExecutors(f.store,[f.binding],()=>f.flow,()=>[{id:'chief',role:'chief',office}],()=>true,r=>f.authority.receipt(r));
  for(const key of ['first-note','second-note']){
    await f.service.call('clarify',{office,request:id,text:key,sequence:f.store.get(id)!.sequence,key},f.caller);
    await f.flow.syncClarification(id,f.store.effects(id).find(e=>e.operation==='clarify'&&e.state==='prepared')!.id,()=>{});
  }
  const prompts:string[]=[];
  const notify=new RequestNotifications(f.store,f.binding,{ready:()=>true,deliver:(_,s)=>{prompts.push(s);return true;}});
  for(const e of f.store.effects(id).filter(e=>e.operation==='notify-chief'))notify.deliver(original,e,()=>{});
  assert.equal(prompts.length,1);assert.match(prompts[0],/clarificationsNext.*Use take once/);
  const page=(clarificationAfter:number)=>api.call('chief',office,{operation:'read',request:id,arguments:{clarificationAfter}}) as Promise<any>;
  const one=await page(0),two=await page(one.clarificationsNext);
  assert.equal(one.clarifications[0].text,'first-note');assert.equal(two.clarifications[0].text,'second-note');
  assert.equal(two.clarificationsNext,null);assert.doesNotMatch(two.chiefGuidance,/operation="revise"/);
  const row=await f.flow.take(id,two.sequence,f.actor('chief'));
  const hint=(x:Partial<RequestRow>)=>chiefGuidance(f.store,f.binding,{...row,...x});
  assert.match(hint({pr:{id:2,sha:f.sha,state:'closed'},attempt:2}),/Leave the rejected PR closed/);
  assert.match(hint({execution:'uncertain'}),/Pause/);
  assert.match(hint({execution:'publishing',pr:{id:3,sha:f.sha,state:'merged'}}),/wait for verified publication/);
  assert.match(chiefGuidance(f.store,f.binding,row,{freshness:'unavailable'}),/Pause/);
});

test('a policy change needs the requester clarification and chief adoption; preserves the same issue',async t=>{
  const f=fixture(t),prior=policyHash(f.binding.policy);
  const receipt=await f.submit({policyHash:prior}),id=receipt.request;
  await f.flow.register(id,()=>{});
  await f.flow.take(id,f.store.get(id)!.sequence,f.actor('chief'));
  const original=f.store.get(id)!;
  const clarification='Authorize the derived registry backlink only.';
  f.binding.policy.revision++;
  const target=policyHash(f.binding.policy);
  const service=new OfficeRequests(f.instance,f.authority,[f.binding],f.providerV2,f.store,OPEN_TEST_GATES,()=>100,undefined,()=>f.flow);
  await service.call('clarify',{office:f.binding.id,request:id,text:clarification,sequence:original.sequence,key:'one-scope-change'},f.caller);
  const effect=f.store.effects(id).find(e=>e.operation==='clarify')!;
  await f.flow.syncClarification(id,effect.id,()=>{});
  const current=f.store.get(id)!;
  assert.equal(current.policyHash,prior);
  await assert.rejects(f.flow.revise(id,current.sequence,f.actor('chief')),/POLICY_REVIEW_REQUIRED/);
  const criteria=['valid Markdown and the authorized backlink'];
  const next=new DocumentWorkflow(f.store,f.providerV2,f.binding,f.instance,f.blobs,f.publisher,()=>100,undefined,
    ()=>[{request:id,previous:prior,target,revision:current.revision,clarification,criteria}]);
  await assert.rejects(next.revise(id,current.sequence,f.actor('analyst-1')),/FORBIDDEN/);
  const adopted=await next.revise(id,current.sequence,f.actor('chief'));
  assert.equal(adopted.issue?.issueId,original.issue?.issueId);
  assert.equal(adopted.issue?.state,'open');
  assert.equal(adopted.policyHash,target);
  assert.deepEqual(adopted.criteria,criteria);
  assert.deepEqual(adopted.approvals,[]);
  assert.equal(adopted.pr,undefined);
  assert.equal(adopted.execution,'working');
});
test('multi-file ten-person review, editor PR, rejection same issue and automatic publication before chief completion',async t=>{
  const f=fixture(t),receipt=await f.submit({sources:[{file:'pages/private/hidden.md',required:false}],policyHash:policyHash(f.binding.policy)}),id=receipt.request;
  const run=async(operation:string,who='chief',args?:any)=>{
    const r=f.store.get(id)!,a=f.actor(who);switch(operation){
      case 'take':return f.flow.take(id,r.sequence,a);case 'attest':return f.flow.attest(id,r.sequence,a,'Verified current SHA against synthetic source');
      case 'final-pr':return f.flow.finalPr(id,r.sequence,a);case 'approve':return f.flow.approve(id,r.sequence,a);case 'merge':return f.flow.merge(id,r.sequence,a);
      case 'reject':return f.flow.reject(id,r.sequence,a);case 'stage':return f.flow.stageChanges(id,r.sequence,a,args,r.attempt>1?'Address rejected draft':undefined);
    }
  };
  await f.flow.register(id,()=>{});await run('take');
  const stage=async()=>{const r=f.store.get(id)!,content='# Synthetic page\n',digest=fingerprint(content);
    f.flow.upload(id,r.sequence,f.actor('writer-1'),{digest,bytes:Buffer.byteLength(content),offset:0,base64:Buffer.from(content).toString('base64')});
    return run('stage','writer-1',[{path:'pages/one.md',operation:'create',before:null,after:digest,bytes:Buffer.byteLength(content)}]);};
  await stage();await assert.rejects(run('final-pr','chief'),/FORBIDDEN/);await assert.rejects(run('final-pr','editor-1'),/REVIEWS_REQUIRED/);
  const review=async()=>{for(const role of ['writer','analyst','editor'])for(let n=1;n<=2;n++)await run('attest',role+'-'+n);};
  await review();await run('final-pr','editor-1');const open=f.store.get(id)!,issue=open.issue!.issueId;
  const reviewEffects=()=>f.store.effects(id).filter(e=>e.operation==='notify-chief'&&JSON.parse(e.payload).action==='review');
  assert.equal(reviewEffects().length,1);assert.equal(queueChiefReview(f.store,f.binding,id),false);
  f.store.db.prepare('DELETE FROM effects WHERE id=?').run(reviewEffects()[0].id);
  assert.equal(queueChiefReview(f.store,f.binding,id),true,'An existing PR must receive the previously missing handoff');
  assert.equal(queueChiefReview(f.store,f.binding,id),false);
  let wakeups=0;
  new RequestNotifications(f.store,f.binding,{ready:()=>false,deliver:()=>{throw Error('chief is busy');}})
    .deliver(open,reviewEffects()[0],()=>{});
  assert.equal(reviewEffects()[0].state,'prepared');
  new RequestNotifications(f.store,f.binding,{ready:()=>true,deliver:(_b,prompt)=>{
    assert.match(prompt,new RegExp('PR #'+open.pr!.id+' for SHA '+open.pr!.sha));wakeups++;return true;
  }}).deliver(open,reviewEffects()[0],()=>{});
  assert.equal(reviewEffects()[0].state,'done');assert.equal(wakeups,1);
  assert.equal(f.store.get(id)!.pr!.state,'open');assert.equal(f.store.get(id)!.chiefApproval,undefined);
  await run('reject');
  assert.equal(f.store.get(id)!.issue!.issueId,issue);assert.equal(f.store.get(id)!.attempt,2);assert.equal(f.store.get(id)!.changes,undefined);
  await stage();await assert.rejects(run('final-pr','editor-1'),/REVIEWS_REQUIRED/);await review();await run('final-pr','editor-1');await assert.rejects(run('merge'),/CHIEF_APPROVAL_REQUIRED/);
  await run('approve');
  const handoff=reviewEffects().at(-1)!;
  new RequestNotifications(f.store,f.binding,{ready:()=>true,deliver:()=>{throw Error('stale handoff');}})
    .deliver(f.store.get(id)!,handoff,()=>{});
  assert.equal(reviewEffects().at(-1)!.state,'done','An already approved PR cannot send a stale notification');
  await run('merge');let r=f.store.get(id)!;assert.equal(r.publication!.state,'pending');assert.equal(r.issue!.state,'open');
  assert.equal(f.store.effects(id).filter(e=>e.operation==='publish'&&e.state==='prepared').length,1);
  await assert.rejects(f.flow.complete(id,r.sequence,f.actor('chief')),/DELIVERY_NOT_ATTESTED/);
  f.setBroken(true);await assert.rejects(f.flow.publish(id,()=>{}),/TARGET_UNAVAILABLE/);r=f.store.get(id)!;assert.equal(r.issue!.state,'open');assert.equal(r.publication!.state,'blocked');
  f.setBroken(false);await f.flow.publish(id,()=>{});r=f.store.get(id)!;assert.equal(r.delivery,undefined);
  await f.flow.deliver(id,r.sequence,f.actor('chief'),{'valid Markdown':'pages/one.md SHA256 and target receipt verified'});r=f.store.get(id)!;
  await f.flow.complete(id,r.sequence,f.actor('chief'));r=f.store.get(id)!;
  assert.deepEqual(r.delivery?.limitations,[{index:0,status:'restricted'}]);
  assert.equal(requestCompletion(r,f.binding,{facts:r.issue,freshness:'current'}).state,'completed');
  assert.equal(f.provider.prs.length,2);assert.equal(f.provider.prs[0].state,'closed');
  assert.equal(readdirSync(f.blobs.root).length,0,'Only transient upload buffers are retired after verified completion');
  const proofs=f.store.db.prepare("SELECT kind,payload FROM events WHERE request_id=? AND kind IN ('rejected-document-proof','document-review-proof','completed-document-proof')").all(id) as {kind:string;payload:string}[];
  assert.equal(proofs.filter(e=>e.kind==='document-review-proof').length,12);assert.ok(proofs.some(e=>e.kind==='rejected-document-proof'&&JSON.parse(e.payload).changes.sha));assert.ok(proofs.some(e=>e.kind==='completed-document-proof'&&JSON.parse(e.payload).publication.receipt.digest));
  const service=new OfficeRequests(f.instance,f.authority,[f.binding],f.providerV2,f.store,OPEN_TEST_GATES,()=>100,undefined,()=>f.flow);
  const identity=await service.call('identity',{},f.caller) as any;assert.equal(identity.artifact.format,'per-office-policy');assert.equal(identity.artifact.path,undefined);assert.equal(identity.artifactsByProfile['tracker-documentation-v2'].publication,'verified-git-target');
  const saved=structuredClone(f.binding.policy);
  const next={...f.binding,policy:{...saved,revision:saved.revision+1}};
  const query=(target:OfficeRequests)=>target.call('status',{office:next.id,request:id},f.caller) as Promise<any>;
  const inspect=(archive:boolean)=>new OfficeRequests(f.instance,f.authority,[next],f.providerV2,f.store,OPEN_TEST_GATES,()=>100,undefined,()=>f.flow,
    (office,hash)=>archive&&office===next.id&&hash===policyHash(saved)?saved:undefined);
  assert.equal((await query(inspect(false))).completion.reason,'POLICY_REVISION_CHANGED');
  const archived=inspect(true);
  assert.equal((await query(archived)).completion.state,'completed');
  f.provider.issues.find(i=>i.number===r.issue!.number)!.state='open';
  assert.equal((await query(archived)).completion.reason,'TRACKER_REOPENED');
  f.provider.issues.find(i=>i.number===r.issue!.number)!.state='closed';
  const proof=proofs.find(e=>e.kind==='completed-document-proof')!.payload;
  f.store.db.prepare("UPDATE events SET payload='{}' WHERE request_id=? AND kind='completed-document-proof'").run(id);
  assert.equal((await query(archived)).completion.reason,'POLICY_REVISION_CHANGED');
  f.store.db.prepare("UPDATE events SET payload=? WHERE request_id=? AND kind='completed-document-proof'").run(proof,id);
  f.providerV2.git.read=async()=>Buffer.from('# Synthetic page\n');
  const read=(file='pages/one.md',offset=0,caller=f.caller)=>service.call('delivery',{office:f.binding.id,request:id,file,offset},caller) as Promise<any>;
  assert.equal(Buffer.from((await read()).file.base64,'base64').toString(),'# Synthetic page\n');
  await assert.rejects(read('pages/private/secret.md'),/NOT_FOUND/);await assert.rejects(read('pages/one.md',-1),/INVALID_CURSOR/);
  await assert.rejects(read('pages/one.md',0,{...f.caller,token:f.bob.token}),/NOT_FOUND/);
  f.providerV2.git.read=async()=>Buffer.from('substituted');await assert.rejects(read(),/DELIVERY_CONTENT_CHANGED/);
  f.providerV2.git.read=async()=>{f.grants[0].revoked=true;return Buffer.from('# Synthetic page\n');};await assert.rejects(read(),/UNAUTHORIZED/);
});

test('blob chunks are byte-preserving, replay-safe, bounded and reject substituted data',t=>{
  const f=fixture(t),id='00000000-0000-4000-8000-000000000001',bytes=Buffer.from('é🧪\n'.repeat(6000)),hash=fingerprint(bytes.toString('utf8'));
  const a=bytes.subarray(0,24576),b=bytes.subarray(24576);
  assert.equal(f.blobs.upload(id,1,1,hash,bytes.length,0,a.toString('base64')).received,a.length);
  assert.equal(f.blobs.upload(id,1,1,hash,bytes.length,0,a.toString('base64')).received,a.length);
  assert.throws(()=>f.blobs.upload(id,1,1,hash,bytes.length,1,Buffer.from('wrong').toString('base64')),/CONFLICT/);
  for(let offset=24576;offset<bytes.length;offset+=24576)f.blobs.upload(id,1,1,hash,bytes.length,offset,bytes.subarray(offset,offset+24576).toString('base64'));
  assert.deepEqual(f.blobs.read(id,1,1,hash),bytes);
  assert.throws(()=>f.blobs.upload(id,1,1,'a'.repeat(64),1,0,'Yg=='),/DIGEST_MISMATCH/);
  assert.throws(()=>f.blobs.upload(id,1,1,hash,1048577,0,b.toString('base64')),/INVALID_DOCUMENT_CHUNK/);
});

test('controlled text writing needs no shell and preserves Unicode, cursor retries and drafts across restart',async t=>{
  const f=fixture(t),received=await f.submit({policyHash:policyHash(f.binding.policy)}),id=received.request;await f.flow.register(id,()=>{});await f.flow.take(id,f.store.get(id)!.sequence,f.actor('chief'));
  f.providerV2.git.previous=async()=>null;const sequence=f.store.get(id)!.sequence,chunk='é🧪\n'.repeat(2000),size=Buffer.byteLength(chunk);
  const write=(offset:number,content=chunk,final=false,who='writer-1',file='pages/text.md')=>f.flow.writeDocument(id,sequence,f.actor(who),{file,key:'draft-1',offset,content,final});
  assert.equal((await write(0)).received,size);assert.equal((await write(0)).received,size);
  await assert.rejects(write(0,'substitution'),/DOCUMENT_TEXT_CONFLICT/);await assert.rejects(write(1),/DOCUMENT_TEXT_OFFSET/);
  const restarted=new DocumentBlobs(f.blobs.root);assert.equal(restarted.writeText(id,1,1,'pages/text.md','draft-1',size,chunk,false,1048576).received,size*2);
  const ready=await write(size*2,chunk,true);assert.equal(ready.complete,true);assert.equal(ready.entry!.bytes,size*3);assert.equal(ready.entry!.after,fingerprint(chunk.repeat(3)));assert.equal(ready.entry!.before,null);
  assert.equal((await write(size*2,chunk,true)).entry!.after,ready.entry!.after);
  assert.equal(f.blobs.read(id,1,1,ready.entry!.after).toString('utf8'),chunk.repeat(3));
  await assert.rejects(write(0,'blocked',true,'analyst-1'),/FORBIDDEN/);await assert.rejects(write(0,'blocked',true,'writer-1','sources/facts.md'),/DOCUMENT_PATH_FORBIDDEN/);
  await assert.rejects(write(0,'blocked',true,'writer-1','pages/private/secret.md'),/DOCUMENT_PATH_FORBIDDEN/);await assert.rejects(write(0,'x'.repeat(16001)),/INVALID_DOCUMENT_TEXT/);
  await f.flow.stageChanges(id,sequence,f.actor('writer-1'),[ready.entry!]);await assert.rejects(write(0),/NOT_WORKING/);
});

test('controlled source reads expose complete large Unicode Markdown without shell or base64 decoding',async t=>{
  const f=fixture(t),received=await f.submit({policyHash:policyHash(f.binding.policy)}),id=received.request;await f.flow.register(id,()=>{});await f.flow.take(id,f.store.get(id)!.sequence,f.actor('chief'));
  const text='é🧪文\n'.repeat(8000),bytes=Buffer.from(text);f.providerV2.git.read=async()=>bytes;
  let offset=0,result='';for(;;){const r:any=await f.flow.source(id,f.actor('writer-1'),{file:'pages/large.md',offset});
    assert.equal(r.offset,offset);assert.equal(r.sha256,fingerprint(text));assert.equal(r.bytes,bytes.length);assert.ok(Buffer.byteLength(r.content)<=16000);assert.equal(Buffer.from(r.base64,'base64').toString('utf8'),r.content);assert.ok(!r.content.includes('�'));result+=r.content;if(r.next===null)break;assert.ok(r.next>offset);offset=r.next;}
  assert.equal(result,text);await assert.rejects(f.flow.source(id,f.actor('writer-1'),{file:'pages/large.md',offset:1}),/INVALID_CURSOR/);
});

test('changed multi-file SHA invalidates all reviews and clarification recovers closing the old PR before rework',async t=>{
  const f=fixture(t),received=await f.submit({policyHash:policyHash(f.binding.policy)}),id=received.request;await f.flow.register(id,()=>{});await f.flow.take(id,f.store.get(id)!.sequence,f.actor('chief'));
  const stage=async(value:string)=>{const r=f.store.get(id)!,digest=fingerprint(value);f.flow.upload(id,r.sequence,f.actor('writer-1'),{digest,bytes:Buffer.byteLength(value),offset:0,base64:Buffer.from(value).toString('base64')});
    return f.flow.stageChanges(id,r.sequence,f.actor('writer-1'),[{path:'pages/one.md',operation:'create',before:null,after:digest,bytes:Buffer.byteLength(value)}],r.changes?'Correct factual error':undefined);};
  await stage('# First\n');await assert.rejects(f.flow.attest(id,f.store.get(id)!.sequence,f.actor('analyst-1'),'Premature analysis'),/PRIOR_REVIEWS_REQUIRED/);
  const review=async()=>{for(const role of ['writer','analyst','editor'])for(let n=1;n<=2;n++)await f.flow.attest(id,f.store.get(id)!.sequence,f.actor(role+'-'+n),'Verified current SHA');};
  await review();const old=f.store.get(id)!.changes!.sha;
  await assert.rejects(f.flow.stageChanges(id,f.store.get(id)!.sequence,f.actor('writer-1'),f.store.get(id)!.changes!.files),/REWORK_REASON_REQUIRED/);
  await stage('# Second\n');
  const rework=f.store.get(id)!.rework!;
  assert.equal(rework.previous,old);assert.equal(rework.reason,'Correct factual error');assert.equal(rework.actor,'writer-1');
  assert.deepEqual(rework.repeat,['writing','analysis','editing']);
  f.providerV2.git.diff=async(_b,before,after,file)=>{
    assert.equal(before,old);assert.equal(after,rework.current);assert.equal(file,'pages/one.md');
    return Buffer.from('-First\n+Second\n');
  };
  assert.match((await f.flow.source(id,f.actor('analyst-1'),{file:'pages/one.md',diff:true}) as any).content,/Second/);
  await assert.rejects(f.flow.source(id,f.actor('analyst-1'),{file:'another.md',diff:true}),/NO_PREVIOUS_CHANGESET/);
  assert.notEqual(f.store.get(id)!.changes!.sha,old);assert.equal(f.store.get(id)!.approvals.length,0);
  await assert.rejects(f.flow.finalPr(id,f.store.get(id)!.sequence,f.actor('editor-1')),/REVIEWS_REQUIRED/);await review();await f.flow.finalPr(id,f.store.get(id)!.sequence,f.actor('editor-1'));
  let r=f.store.get(id)!;await f.service.call('clarify',{office:f.binding.id,request:id,text:'Keep the original title',sequence:r.sequence,key:'clarification-1'},f.caller);
  const effect=f.store.effects(id).find(e=>e.operation==='clarify')!;await f.flow.syncClarification(id,effect.id,()=>{});
  const close=f.providerV2.closePr.bind(f.providerV2);let lose=true;f.providerV2.closePr=async(...args)=>{await close(...args);if(lose){lose=false;throw Error('CLOSE_RESPONSE_LOST');}};
  await assert.rejects(f.flow.revise(id,f.store.get(id)!.sequence,f.actor('chief')),/CLOSE_RESPONSE_LOST/);await f.flow.recover(id,who=>f.actor(who));
  r=f.store.get(id)!;assert.equal(r.revision,2);assert.equal(r.attempt,2);assert.equal(r.execution,'working');assert.equal(r.changes,undefined);assert.equal(r.pr,undefined);assert.equal(r.approvals.length,0);assert.equal(f.provider.prs[0].state,'closed');assert.equal(f.provider.issues.length,1);
  const proof=JSON.parse((f.store.db.prepare("SELECT payload FROM events WHERE kind='revised-document-proof'").get() as any).payload);
  f.providerV2.git.read=async()=>Buffer.from('# Second\n');
  await assert.rejects(f.flow.restage(id,r.sequence,f.actor('editor-1'),proof.changes.sha,'retry'),/FORBIDDEN/);
  await assert.rejects(f.flow.restage(id,r.sequence,f.actor('chief'),old,'retry'),/NO_PREVIOUS_CHANGESET/);
  const staged=await f.flow.restage(id,r.sequence,f.actor('chief'),proof.changes.sha,'retry');
  assert.deepEqual(staged.approvals,[]);assert.equal(staged.pr,undefined);assert.equal(staged.attempt,2);
});

test('a definitive provider merge-not-ready response is retried as the same durable intent',async t=>{
  const f=fixture(t),received=await f.submit({policyHash:policyHash(f.binding.policy)}),id=received.request;await f.flow.register(id,()=>{});await f.flow.take(id,f.store.get(id)!.sequence,f.actor('chief'));
  const value='# Retry-safe merge\n',digest=fingerprint(value);f.flow.upload(id,f.store.get(id)!.sequence,f.actor('writer-1'),{digest,bytes:Buffer.byteLength(value),offset:0,base64:Buffer.from(value).toString('base64')});
  await f.flow.stageChanges(id,f.store.get(id)!.sequence,f.actor('writer-1'),[{path:'pages/retry.md',operation:'create',before:null,after:digest,bytes:Buffer.byteLength(value)}]);
  for(const role of ['writer','analyst','editor'])for(let n=1;n<=2;n++)await f.flow.attest(id,f.store.get(id)!.sequence,f.actor(role+'-'+n),'Verified current SHA');
  await f.flow.finalPr(id,f.store.get(id)!.sequence,f.actor('editor-1'));await f.flow.approve(id,f.store.get(id)!.sequence,f.actor('chief'));
  const merge=f.providerV2.mergeBy.bind(f.providerV2);let calls=0;
  f.providerV2.mergeBy=async(...args)=>{assert.equal(args[3],true);if(++calls===1)throw new RequestError('PROVIDER_MERGE_NOT_READY',409);return merge(...args);};
  await assert.rejects(f.flow.merge(id,f.store.get(id)!.sequence,f.actor('chief')),/PROVIDER_MERGE_NOT_READY/);
  assert.equal(f.store.effects(id).find(e=>e.operation==='document-merge')!.state,'prepared');assert.equal(f.store.get(id)!.anomaly,undefined);
  await f.flow.recover(id,who=>f.actor(who));assert.equal(calls,2);assert.equal(f.store.effects(id).filter(e=>e.operation==='document-merge').length,1);assert.equal(f.store.effects(id).filter(e=>e.operation==='publish').length,1);
});

test('missing transfer bytes fail before reserving an external effect; rework reuses only proven Git bytes',async t=>{
  const f=fixture(t),received=await f.submit({policyHash:policyHash(f.binding.policy)}),id=received.request;await f.flow.register(id,()=>{});await f.flow.take(id,f.store.get(id)!.sequence,f.actor('chief'));
  const text='# Proven bytes\n',digest=fingerprint(text),file={path:'pages/reuse.md',operation:'create' as const,before:null,after:digest,bytes:Buffer.byteLength(text)};
  const before=f.store.effects(id).length;
  await assert.rejects(f.flow.stageChanges(id,f.store.get(id)!.sequence,f.actor('writer-1'),[file]),/DOCUMENT_CONTENT_REQUIRED/);
  assert.equal(f.store.effects(id).length,before);assert.equal(f.store.get(id)!.execution,'working');assert.equal(f.store.get(id)!.anomaly,undefined);
  f.flow.upload(id,f.store.get(id)!.sequence,f.actor('writer-1'),{digest,bytes:file.bytes,offset:0,base64:Buffer.from(text).toString('base64')});await f.flow.stageChanges(id,f.store.get(id)!.sequence,f.actor('writer-1'),[file]);
  const prior=f.store.get(id)!.changes!.sha;for(const role of ['writer','analyst','editor'])for(let n=1;n<=2;n++)await f.flow.attest(id,f.store.get(id)!.sequence,f.actor(role+'-'+n),'Verified current SHA');
  await f.flow.finalPr(id,f.store.get(id)!.sequence,f.actor('editor-1'));await f.flow.reject(id,f.store.get(id)!.sequence,f.actor('chief'));assert.equal(readdirSync(f.blobs.root).length,0);
  f.providerV2.git.read=async()=>Buffer.from('substituted Git bytes');await assert.rejects(f.flow.stageChanges(id,f.store.get(id)!.sequence,f.actor('writer-1'),[file]),/DOCUMENT_BLOB_MISMATCH/);assert.equal(f.store.get(id)!.execution,'working');
  f.providerV2.git.read=async(_b,sha,path)=>{assert.equal(sha,prior);assert.equal(path,file.path);return Buffer.from(text);};
  await f.flow.stageChanges(id,f.store.get(id)!.sequence,f.actor('writer-1'),[file],'Re-evaluate after rejection');assert.equal(f.store.get(id)!.approvals.length,0);assert.equal(f.store.get(id)!.attempt,2);
});

async function existingPublished(t:any){
  const f=fixture(t),criteria=['Primo criterio esatto','Criterio Unicode 🧪'];
  const {request:id}=await f.submit({criteria,policyHash:policyHash(f.binding.policy)});await f.flow.register(id,()=>{});await f.flow.take(id,f.store.get(id)!.sequence,f.actor('chief'));
  const r=f.store.get(id)!,content='# Fiction\n',digest=fingerprint(content);
  f.flow.upload(id,r.sequence,f.actor('writer-1'),{digest,bytes:Buffer.byteLength(content),offset:0,base64:Buffer.from(content).toString('base64')});
  await f.flow.stageChanges(id,r.sequence,f.actor('writer-1'),[{path:'pages/one.md',operation:'create',before:null,after:digest,bytes:Buffer.byteLength(content)}]);
  for(const role of ['writer','analyst','editor'])for(let n=1;n<=2;n++)await f.flow.attest(id,f.store.get(id)!.sequence,f.actor(role+'-'+n),'Verified exact SHA');
  await f.flow.finalPr(id,f.store.get(id)!.sequence,f.actor('editor-1'));await f.flow.approve(id,f.store.get(id)!.sequence,f.actor('chief'));await f.flow.merge(id,f.store.get(id)!.sequence,f.actor('chief'));await f.flow.publish(id,()=>{});
  // Model the already sent notification without inventing a delivery or closure.
  const initial=f.store.effects(id).find(e=>e.operation==='notify-chief'&&JSON.parse(e.payload).action==='publication')!;
  new RequestNotifications(f.store,f.binding,{ready:()=>true,deliver:()=>true}).deliver(f.store.get(id)!,initial,()=>f.authority.receipt(f.store.get(id)!));
  const counts={merge:0,publish:0,close:0,verify:0};
  const merge=f.providerV2.mergeBy.bind(f.providerV2),close=f.providerV2.closeBy.bind(f.providerV2),apply=f.flow.publisher.apply.bind(f.flow.publisher);
  f.providerV2.mergeBy=async(...args)=>{counts.merge++;return merge(...args);};f.providerV2.closeBy=async(...args)=>{counts.close++;return close(...args);};
  f.flow.publisher.apply=async(...args)=>{if(args[0]==='publish')counts.publish++;else counts.verify++;return apply(...args);};
  const evidence=Object.fromEntries(criteria.map(c=>[c,'Reviewed pages/one.md at exact SHA and verified target receipt']));
  const api=new RequestExecutors(f.store,[f.binding],()=>f.flow,()=>[{id:'chief',office:f.binding.id,role:'chief'},{id:'editor-1',office:f.binding.id,role:'editor'}],()=>true,row=>f.authority.receipt(row));
  return {...f,id,criteria,evidence,api,counts};
}

test('delivery contract gives exact criterion keys and actionable shape/value errors without changing policy',async t=>{
  const f=await existingPublished(t),before=policyHash(f.binding.policy);
  const row:any=await f.api.call('chief',f.binding.id,{operation:'read',request:f.id});
  assert.deepEqual(Object.keys(row.deliveryContract.example.arguments.evidence),f.criteria);
  assert.equal(row.deliveryContract.example.sequence,row.sequence);assert.equal(row.deliveryContract.next,'deliver');
  for(const bad of ['plain evidence',[],null,{'Primo criterio esatto':{proof:'nested'}},{'Primo criterio esatto':'','Criterio Unicode 🧪':'ok'},{wrong:'ok'},Object.fromEntries(f.criteria.map(c=>[c,'x'.repeat(2001)]))]){
    await assert.rejects(f.api.call('chief',f.binding.id,{operation:'deliver',request:f.id,sequence:row.sequence,arguments:{evidence:bad}}),(e:any)=>{
      assert.match(e.hint,/EVERY string in criteria verbatim/);assert.match(refusal(e.status,{error:e.message,hint:e.hint}),/deliveryContract.example/);return true;
    });
  }
  assert.throws(()=>deliveryEvidence(Object.create(Object.fromEntries(f.criteria.map(c=>[c,'inherited']))),f.criteria),/CRITERIA_NOT_ATTESTED/);
  assert.equal(policyHash(f.binding.policy),before);assert.equal(f.store.get(f.id)!.delivery,undefined);assert.equal(f.counts.close,0);
});

test('existing publishing/verified/open request resumes once with same chief and receipt, then attests/closes once',async t=>{
  const f=await existingPublished(t),row=f.store.get(f.id)!,receipt=JSON.stringify(row.publication!.receipt),before=policyHash(f.binding.policy),sequence=row.sequence;
  const chief=f.api.recoveryActor('chief',f.binding.id,row);
  const first=await f.flow.resumeDelivery(f.id,sequence,chief,'resume-v1');assert.equal(first.replay,false);
  const replay=await f.flow.resumeDelivery(f.id,sequence,chief,'resume-v1');assert.equal(replay.replay,true);
  const effects=f.store.effects(f.id).filter(e=>e.operation==='notify-chief'&&JSON.parse(e.payload).action==='delivery-resume');assert.equal(effects.length,1);
  let prompts:string[]=[];const notify=new RequestNotifications(f.store,f.binding,{ready:()=>true,deliver:(_b,prompt)=>{prompts.push(prompt);return true;}});
  notify.deliver(f.store.get(f.id)!,effects[0],()=>f.authority.receipt(f.store.get(f.id)!));notify.deliver(f.store.get(f.id)!,f.store.effects(f.id).find(e=>e.id===effects[0].id)!,()=>{});
  assert.equal(prompts.length,1);assert.match(prompts[0],/Primo criterio esatto/);assert.match(prompts[0],/Never take, revise, delegate, merge or publish again/);
  const call=async(operation:string,args={})=>f.api.call('chief',f.binding.id,{operation,request:f.id,sequence:f.store.get(f.id)!.sequence,arguments:args});
  await call('deliver',{evidence:f.evidence});const attested=f.store.get(f.id)!.sequence;await call('deliver',{evidence:f.evidence});assert.equal(f.store.get(f.id)!.sequence,attested);
  await assert.rejects(call('deliver',{evidence:{...f.evidence,[f.criteria[0]]:'different'}}),/DELIVERY_ALREADY_ATTESTED/);
  await call('complete');const closed=f.store.get(f.id)!.sequence;await call('complete');assert.equal(f.store.get(f.id)!.sequence,closed);
  assert.equal((await f.flow.resumeDelivery(f.id,sequence,chief,'resume-v1')).replay,true);
  assert.deepEqual({merge:f.counts.merge,publish:f.counts.publish,close:f.counts.close},{merge:0,publish:0,close:1});
  assert.equal(f.store.db.prepare("SELECT count(*) n FROM events WHERE request_id=? AND kind='chief-delivery-attested'").get(f.id)!.n,1);
  assert.equal(JSON.stringify(f.store.get(f.id)!.publication!.receipt),receipt);assert.equal(policyHash(f.binding.policy),before);
});

test('delivery resume denies foreign/revoked chief, stale commands, missing publication and changed receipt',async t=>{
  const f=await existingPublished(t),r=f.store.get(f.id)!,n=f.store.effects(f.id).length;
  for(const actor of [f.actor('editor-1'),f.actor('not-the-chief'),{...f.actor('chief'),authorized:()=>false}])await assert.rejects(f.flow.resumeDelivery(f.id,r.sequence,actor,'denied'),/FORBIDDEN/);
  await assert.rejects(f.flow.resumeDelivery(f.id,r.sequence-1,f.actor('chief'),'stale'),/REVISION_CONFLICT/);
  f.setBroken(true);await assert.rejects(f.flow.resumeDelivery(f.id,r.sequence,f.actor('chief'),'target-down'),/TARGET_UNAVAILABLE/);f.setBroken(false);
  f.grants[0].revoked=true;await assert.rejects(f.flow.resumeDelivery(f.id,r.sequence,f.api.recoveryActor('chief',f.binding.id,r),'revoked'),/FORBIDDEN/);f.grants[0].revoked=false;
  assert.equal(f.store.effects(f.id).length,n);assert.equal(f.counts.merge,0);assert.equal(f.counts.publish,0);
});

test('restart preserves resume key and existing attestation; notification requests only completion',async t=>{
  const f=await existingPublished(t),r=f.store.get(f.id)!;
  await f.flow.deliver(f.id,r.sequence,f.actor('chief'),f.evidence);const row=f.store.get(f.id)!;
  await f.flow.resumeDelivery(f.id,row.sequence,f.actor('chief'),'after-attestation');
  f.store.close();const store=new RequestStore(f.file,f.instance,false,()=>100),flow=new DocumentWorkflow(store,f.providerV2,f.binding,f.instance,f.blobs,f.flow.publisher);
  try{
    const replay=await flow.resumeDelivery(f.id,row.sequence,f.actor('chief'),'after-attestation');assert.equal(replay.replay,true);
    const pending=store.effects(f.id).find(e=>e.operation==='notify-chief'&&JSON.parse(e.payload).action==='delivery-resume')!;
    let prompt='';new RequestNotifications(store,f.binding,{ready:()=>true,deliver:(_b,p)=>{prompt=p;return true;}}).deliver(store.get(f.id)!,pending,()=>f.authority.receipt(store.get(f.id)!));
    assert.match(prompt,/ALREADY attested/);assert.match(prompt,/Do not deliver again/);
    await flow.complete(f.id,store.get(f.id)!.sequence,f.actor('chief'));await flow.complete(f.id,store.get(f.id)!.sequence,f.actor('chief'));
    assert.equal(store.get(f.id)!.issue!.state,'closed');assert.equal(f.counts.close,1);assert.equal(f.counts.merge,0);assert.equal(f.counts.publish,0);
    assert.equal(store.db.prepare("SELECT count(*) n FROM events WHERE request_id=? AND kind='chief-delivery-attested'").get(f.id)!.n,1);
  }finally{store.close();}
});

test('resume rejects unverified or substituted persisted receipts and revoked authority after verification',async t=>{
  const f=await existingPublished(t),r=f.store.get(f.id)!,receipt=r.publication!.receipt!;
  f.store.update(f.id,r.sequence,'synthetic-corrupted-receipt',row=>{row.publication!.receipt={...receipt,digest:'0'.repeat(64)};});
  await assert.rejects(f.flow.resumeDelivery(f.id,f.store.get(f.id)!.sequence,f.actor('chief'),'bad-receipt'),/PUBLICATION_RECEIPT_CHANGED/);
  f.store.update(f.id,f.store.get(f.id)!.sequence,'synthetic-restored-receipt',row=>{row.publication!.receipt=receipt;});
  let authorized=true;const original=f.flow.publisher.apply.bind(f.flow.publisher);
  f.flow.publisher.apply=async(...args)=>{const proof=await original(...args);authorized=false;return proof;};
  await assert.rejects(f.flow.resumeDelivery(f.id,f.store.get(f.id)!.sequence,{...f.actor('chief'),authorized:()=>authorized},'revoked-after-await'),/FORBIDDEN/);
  assert.equal(f.store.effects(f.id).filter(e=>JSON.parse(e.payload).action==='delivery-resume').length,0);
  assert.equal(f.counts.merge,0);assert.equal(f.counts.publish,0);
});

test('pending resume survives process restart before attestation; busy chief waits and conflicting retry is denied',async t=>{
  const f=await existingPublished(t),row=f.store.get(f.id)!;await f.flow.resumeDelivery(f.id,row.sequence,f.actor('chief'),'pending-resume');
  await assert.rejects(f.flow.resumeDelivery(f.id,row.sequence+1,f.actor('chief'),'pending-resume'),/IDEMPOTENCY_CONFLICT/);
  f.store.close();const store=new RequestStore(f.file,f.instance,false,()=>100),flow=new DocumentWorkflow(store,f.providerV2,f.binding,f.instance,f.blobs,f.flow.publisher);
  try{
    assert.equal((await flow.resumeDelivery(f.id,row.sequence,f.actor('chief'),'pending-resume')).replay,true);
    const effect=store.effects(f.id).find(e=>JSON.parse(e.payload).action==='delivery-resume')!;let sent=0,ready=false;
    const target=new RequestNotifications(store,f.binding,{ready:()=>ready,deliver:()=>{sent++;return true;}});
    target.deliver(store.get(f.id)!,effect,()=>{});assert.equal(sent,0);assert.equal(store.effects(f.id).find(e=>e.id===effect.id)!.state,'prepared');
    ready=true;target.deliver(store.get(f.id)!,effect,()=>f.authority.receipt(store.get(f.id)!));assert.equal(sent,1);
    assert.throws(()=>deliveryEvidence(deliveryContract(store.get(f.id)!).example.arguments.evidence,f.criteria),/INVALID_EVIDENCE/);
    await flow.deliver(f.id,store.get(f.id)!.sequence,f.actor('chief'),f.evidence);await flow.complete(f.id,store.get(f.id)!.sequence,f.actor('chief'));
    assert.equal(f.counts.close,1);assert.equal(f.counts.publish,0);assert.equal(f.counts.merge,0);
  }finally{store.close();}
});

test('already durable operator intent is a no-op after grant expiry, while pending notification remains revoked',async t=>{
 const f=await existingPublished(t),row=f.store.get(f.id)!;await f.flow.resumeDelivery(f.id,row.sequence,f.actor('chief'),'accepted-before-expiry');
 f.grants[0].revoked=true;const n=f.store.effects(f.id).length;
 assert.equal(f.flow.deliveryResumeRecorded(f.id,row.sequence,'accepted-before-expiry'),true);
 assert.equal(f.store.effects(f.id).length,n);
 const effect=f.store.effects(f.id).find(e=>JSON.parse(e.payload).action==='delivery-resume')!;
 assert.throws(()=>new RequestNotifications(f.store,f.binding,{ready:()=>true,deliver:()=>{throw Error('must not dispatch');}}).deliver(f.store.get(f.id)!,effect,()=>f.authority.receipt(f.store.get(f.id)!)),/UNAUTHORIZED/);
 assert.equal(f.store.effects(f.id).find(e=>e.id===effect.id)!.state,'prepared');assert.equal(f.counts.close,0);assert.equal(f.counts.merge,0);assert.equal(f.counts.publish,0);
});

test('lost chief approval in a pre-existing publication is refused before a new resume intent',async t=>{
 const f=await existingPublished(t),row=f.store.get(f.id)!;
 f.store.update(f.id,row.sequence,'synthetic-lost-approval',r=>{delete r.chiefApproval;});
 await assert.rejects(f.flow.resumeDelivery(f.id,f.store.get(f.id)!.sequence,f.actor('chief'),'missing-approval'),/PUBLICATION_EVIDENCE_CONFLICT/);
 assert.equal(f.store.effects(f.id).filter(e=>JSON.parse(e.payload).action==='delivery-resume').length,0);
 assert.equal(f.counts.merge,0);assert.equal(f.counts.publish,0);assert.equal(f.counts.close,0);
});

test('source preflight distinguishes optional, mandatory and protected inputs without querying restricted paths',async t=>{
  const f=fixture(t),sources=[{file:'sources/a.md',required:true},{file:'pages/private/hidden.md',required:false},{file:'sources/missing.md',required:true}];
  const {request:id}=await f.submit({policyHash:policyHash(f.binding.policy),sources});
  await f.flow.register(id,()=>{});
  let missing=true;const reads:string[]=[];
  f.providerV2.git.read=async(_,base,file)=>{reads.push(file);assert.equal(base,f.base);
    if(missing&&file.endsWith('missing.md'))throw new RequestError('SOURCE_MISSING',404);return Buffer.from('ok');};
  const take=()=>f.flow.take(id,f.store.get(id)!.sequence,f.actor('chief'));
  const r=await take();
  assert.equal(r.acceptedBy,undefined);assert.equal(r.blocked?.code,'REQUIRED_SOURCE_UNAVAILABLE');
  assert.deepEqual(r.sourceChecks?.status,['available','restricted','missing']);
  assert.deepEqual(reads,['sources/a.md','sources/missing.md']);
  const state=await f.service.call('status',{office:'documents',request:id},f.caller) as any;
  assert.equal(state.progress.phase,'blocked');assert.ok(!JSON.stringify(state).includes('hidden.md'));
  missing=false;
  const accepted=await take();assert.equal(accepted.acceptedBy,'chief');assert.equal(accepted.blocked,undefined);
  assert.deepEqual(accepted.sourceChecks?.status,['available','restricted','available']);
});

test('ten synthetic identities in the fixture, delegated workers and exact SHA reviews stay distinct on board and requester status',async t=>{
  const f=fixture(t),{request:id}=await f.submit({policyHash:policyHash(f.binding.policy)});
  const office=f.binding.id;
  const team:any[]=[{id:'chief',role:'chief',office},...['writer','analyst','editor'].flatMap(role=>['lead','1','2'].map(n=>({id:role+'-'+n,role,office})))];
  const api=new RequestExecutors(f.store,[f.binding],()=>f.flow,()=>team,()=>true,row=>f.authority.receipt(row));
  const run=(worker:string,operation:string,args={})=>api.call(worker,office,{request:id,operation,arguments:args,sequence:f.store.get(id)!.sequence});
  const status=async()=>((await f.service.call('status',{office,request:id},f.caller)) as any).progress;
  await f.flow.register(id,()=>{});assert.equal((await status()).phase,'awaiting-chief');
  await run('chief','take');
  for(const w of team.slice(1))await run('chief','delegate',{worker:w.id});
  const content='Test source',digest=fingerprint(content);
  f.flow.upload(id,f.store.get(id)!.sequence,f.actor('writer-1'),{digest,bytes:content.length,offset:0,base64:Buffer.from(content).toString('base64')});
  await run('writer-1','stage-changes',{files:[{path:'pages/check.md',operation:'create',before:null,after:digest,bytes:content.length}]});
  for(const [role,phase] of [['writer','writing'],['analyst','analysis'],['editor','editing']]){
    const p=await status();assert.equal(p.phase,phase);assert.equal(p.assigned.length,9);assert.ok(p.at);
    assert.deepEqual(f.service.board(office,undefined,true)[0].reviews,p.reviews);
    for(const w of team.filter(w=>w.role===role))await run(w.id,'attest',{evidence:'Verified '+p.sha});
  }
  const p=await status();assert.equal(p.phase,'awaiting-pr');assert.deepEqual(p.reviews.map((r:any)=>r.actors.length),[3,3,3]);
  assert.ok(!JSON.stringify(p).includes('Verified '));
  await run('editor-lead','final-pr');assert.equal((await status()).phase,'chief-review');
  await run('chief','approve');assert.equal((await status()).phase,'awaiting-merge');
  await run('chief','merge');assert.equal((await status()).phase,'publishing');
  await f.flow.publish(id,()=>{});assert.equal((await status()).phase,'awaiting-delivery');
  await run('chief','deliver',{evidence:{'valid Markdown':'verified'}});assert.equal((await status()).phase,'awaiting-closure');
  await run('chief','complete');assert.equal((await status()).phase,'completed');
});

import {DocumentValidator} from '../src/server/requests/document-validation.js';
import {DocumentGit} from '../src/server/requests/document-git.js';
import {registryError,registryFailure} from '../src/server/requests/registry-failure.js';
import {execFileSync} from 'node:child_process';
import {mkdirSync,writeFileSync} from 'node:fs';

test('registry blockage is durable, scoped and recoverable for 2+3+4 updates on one Git commit',async t=>{
  const f=fixture(t),office=f.binding.id,p=f.binding.policy.documentation!;
  const git=(args:string[],input?:Buffer,extra?:NodeJS.ProcessEnv)=>execFileSync('git',args,{
    cwd:f.dir,input,env:{...process.env,GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',
      GIT_CONFIG_NOSYSTEM:'1',GIT_AUTHOR_NAME:'Test',GIT_COMMITTER_NAME:'Test',GIT_AUTHOR_EMAIL:'t@example.invalid',
      GIT_COMMITTER_EMAIL:'t@example.invalid',...extra},stdio:'pipe'});
  const bare=path.join(f.dir,'remote.git'),dir=path.join(f.dir,'requests','documents.git');
  const pages=Array.from({length:9},(_,i)=>'pages/'+i+'.md');
  const original=JSON.stringify({sources:[{id:'safe',pages:[]},{id:'private',pages:['untouched.md']}]},null,2)+'\n';
  git(['init','-q','-b','main']);
  mkdirSync(path.join(f.dir,'pages'));mkdirSync(path.dirname(path.join(f.dir,REGISTRY)),{recursive:true});
  for(const file of pages)writeFileSync(path.join(f.dir,file),'before '+file);
  writeFileSync(path.join(f.dir,REGISTRY),original);
  git(['add','--','pages/',REGISTRY]);git(['commit','-qm','Initial fixture']);
  git(['clone','--bare','--no-hardlinks','.',bare]);
  const base=git(['rev-parse','HEAD']).toString().trim();
  const identity={server:f.binding.server,repository:f.binding.repository,login:'fixture',token:()=>{throw Error('No network');}};
  const local=new DocumentGit(dir,identity,async(args,input,extra)=>git(['--git-dir',dir,
    ...args.map(arg=>arg==='https://forgejo.invalid/test/documents.git'?bare:arg)],input,extra));
  Object.assign(f.providerV2,{git:local,head:()=>local.head('main')});
  p.validation={id:'fixture',digest:'1'.repeat(64)};
  p.sourceRegistry={format:'wiki-source-pages-v1',path:REGISTRY,sourceIds:['safe']};
  const policy=policyHash(f.binding.policy);
  const scopeDigest=fingerprint(canonical({allowed:p.allowed,protected:p.protected,
    maxFiles:p.maxFiles,maxFileBytes:p.maxFileBytes,maxTotalBytes:p.maxTotalBytes,sourceRegistry:p.sourceRegistry}));
  const publisher=new SshPublisher(f.publisher.target,async()=>({version:1,target:p.target,instance:f.instance,office,
    repositoryId:1,remote:f.publisher.target.remote,branch:'main',exclusive:'dedicated-owner',head:base,scopeDigest}));
  let bad=true;
  // Only the pinned Linux subprocess is doubled here. Its own CLI test uses real git show and --derive.
  const validator=Object.assign(Object.create(DocumentValidator.prototype),{digest:p.validation.digest,
    async invoke(job:any){
      assert.deepEqual(job.sourceIds,['safe']);assert.equal(job.files.length,9);
      assert.ok(job.files.every((x:any)=>!x.content.includes('\r')));
      if(bad)throw new RequestError(registryError(25).code,409,'PRIVATE-DETAIL');
      const data=backlinks(Buffer.from(original),new Map(job.files.map((x:any)=>[x.path,Buffer.from(x.content)])));
      return {changed:true,before:fingerprint(original),after:fingerprint(data.toString()),content:data.toString('base64'),size:data.length};
    }});
  const team:any[]=[{id:'chief',role:'chief',office},...['lead','1','2','3'].map(n=>({id:'writer-'+n,role:'writer',office}))];
  const {request:id}=await f.submit({policyHash:policy,sources:[{file:'pages/private/hidden.md',required:false}]});
  function connect(store:RequestStore){
    const flow=new DocumentWorkflow(store,f.providerV2,f.binding,f.instance,f.blobs,publisher,Date.now,validator);
    const service=new OfficeRequests(f.instance,f.authority,[f.binding],f.providerV2,store,OPEN_TEST_GATES,()=>100,undefined,()=>flow);
    const api=new RequestExecutors(store,[f.binding],()=>flow,()=>team,()=>true,row=>f.authority.receipt(row));
    const run=(worker:string,operation:string,args={},sequence=store.get(id)!.sequence)=>
      api.call(worker,office,{request:id,operation,arguments:args,sequence}) as Promise<any>;
    return {flow,service,run,status:()=>service.call('status',{office,request:id},f.caller) as Promise<any>};
  }
  const first=connect(f.store);
  await first.flow.register(id,()=>{});await first.run('chief','take');
  for(const w of team.slice(1))await first.run('chief','delegate',{worker:w.id});
  const files=[];
  for(const [i,file] of pages.entries()){
    const content=('---\ntipo: "procedura"\nfonti: ["safe"]\n---\n# Test '+i+'\n').replace(/\n/g,i===8?'\r\n':'\n');
    const {entry}=await first.run(i<2?'writer-1':i<5?'writer-2':'writer-3','write-document',{file,key:'draft-'+i,offset:0,content,final:true});
    assert.equal(entry.before,fingerprint('before '+file));files.push(entry);
  }
  const prior=f.store.get(id)!;
  await assert.rejects(first.run('writer-lead','stage-changes',{files}),/DOCUMENT_REGISTRY_REFERENCES/);
  const blocked=await first.status();
  assert.equal(blocked.sequence,prior.sequence+1);assert.equal(blocked.technical,'blocked');
  assert.equal(blocked.progress.phase,'blocked');assert.equal(blocked.progress.sha,null);
  assert.equal(blocked.sourceChecks.results[0].status,'restricted');
  assert.match(blocked.blocked.action,/stage-changes/);
  const board=first.service.board(office,undefined,true)[0];
  assert.equal(board.phase,'blocked');assert.equal(board.recovery,blocked.blocked.action);
  assert.equal(board.waitingFor,blocked.blocked.code);
  assert.doesNotMatch(JSON.stringify([blocked,board]),/hidden\.md|PRIVATE-DETAIL/);
  assert.equal(f.store.effects(id).filter(e=>e.operation==='document-stage').length,0);
  assert.equal(git(['--git-dir',bare,'branch','--list','aop/*']).length,0);
  f.store.close();
  const store=new RequestStore(f.file,f.instance,false,()=>100);
  try{
    const second=connect(store);
    assert.deepEqual((await second.status()).blocked,blocked.blocked);
    await assert.rejects(second.run('writer-lead','stage-changes',{files},prior.sequence),/REVISION_CONFLICT/);
    await assert.rejects(second.run('stranger','stage-changes',{files}),/FORBIDDEN/);
    bad=false;
    await second.run('writer-lead','stage-changes',{files});
    const row=store.get(id)!,candidate=row.changes!;
    assert.equal(row.revision,prior.revision);assert.equal(row.attempt,prior.attempt);
    assert.equal(row.issue!.number,prior.issue!.number);assert.equal(row.policyHash,policy);
    assert.equal(row.blocked,undefined);assert.equal(row.approvals.length,0);
    assert.equal(candidate.files.length,10);assert.equal(candidate.digest,changeDigest(base,candidate.files));
    assert.equal(git(['--git-dir',bare,'rev-parse','refs/heads/aop/'+id+'/attempt/'+row.attempt]).toString().trim(),candidate.sha);
    await local.verify(base,candidate.sha,candidate.files);
    assert.match(git(['--git-dir',bare,'show',candidate.sha+':'+pages[8]]).toString(),/\r\n/);
    assert.equal((await second.status()).progress.phase,'writing');
    await second.run('writer-lead','attest',{evidence:'verified'});
    assert.equal(store.get(id)!.approvals[0].sha,candidate.sha);
    t.diagnostic('Synthetic SHA '+candidate.sha+' manifest '+candidate.digest);
    bad=true;
    await assert.rejects(second.run('writer-1','stage-changes',{files,reason:'replacement'}),/DOCUMENT_REGISTRY_REFERENCES/);
    await assert.rejects(second.run('writer-1','attest',{evidence:'obsolete'}),/RESTAGE_REQUIRED/);
    assert.equal(store.get(id)!.approvals.length,1);
  }finally{store.close();}
});

test('registry diagnostics expose only fixed categories and never raw parser output',async()=>{
  for(const [code,reason] of [[20,'STORE'],[21,'PARSER'],[22,'DATA'],[23,'METADATA'],[24,'REFERENCES'],
    [25,'REFERENCES'],[26,'PROTECTED'],[27,'SIZE'],[28,'TIMEOUT'],[1,'PROCESS'],[null,'PROCESS']] as const){
    const e=registryError(code);
    assert.equal(e.code,'DOCUMENT_REGISTRY_'+reason);assert.match(e.hint!,/stage-changes/);
  }
  assert.equal(registryFailure(new Error('private')).code,'DOCUMENT_REGISTRY_PROCESS');
  for(const result of [null,{}, {changed:false,content:'secret'},{changed:true,before:'1'.repeat(64),content:'YQ==',size:1,after:'2'.repeat(64)}]){
    const validator=Object.assign(Object.create(DocumentValidator.prototype),{invoke:async()=>result});
    await assert.rejects(validator.deriveRegistry('dir','base',[]),/DOCUMENT_REGISTRY_INVALID_RESULT/);
  }
});

import {OfficeValidators} from '../src/server/requests/validators.js';
import {saveSettings, settingsDigest, settings} from '../src/server/requests/validator-settings.js';
import {backlinks, REGISTRY} from '../src/server/requests/wiki-metadata.js';
import {validSettings} from '../src/shared/validators.js';

test('wiki registry derivation is bounded, deterministic and only updates pages of the supplied Markdown',()=>{
  const original=Buffer.from(JSON.stringify({sources:[{id:'one',pages:['keep.md','a.md'],history:[1]},{id:'two',pages:[]}]},null,2)+'\n');
  const pages=new Map([['a.md',Buffer.from('---\ntipo: "registro"\nfonti: ["two"]\n---\n')]]);
  const result=backlinks(original,pages);
  assert.deepEqual(JSON.parse(result.toString()).sources,[{id:'one',pages:['keep.md'],history:[1]},{id:'two',pages:['a.md']}]);
  assert.deepEqual(backlinks(result,pages),result);
  assert.throws(()=>backlinks(Buffer.from('{}'),pages));
  pages.set('a.md',Buffer.from('---\ntipo: "registro"\nfonti: ["absent"]\n---\n'));
  assert.throws(()=>backlinks(original,pages),/WIKI_UNKNOWN_SOURCE/);
});

test('controlled validation gates use the current SHA, fail closed and store sanitized proof per revision',async t=>{
  const f=fixture(t),office=f.binding.id;
  const config={version:1,backlinks:false,checks:{wiki:{required:true,phase:'analysis'}}};
  assert(!validSettings({...config,version:2}));assert(!validSettings({...config,checks:{},backlinks:true}));
  assert(!validSettings({...config,command:'arbitrary'}));
  saveSettings(f.dir,office,config,settingsDigest());
  assert.deepEqual(settings(f.dir,office),config);
  assert.throws(()=>saveSettings(f.dir,office,config,settingsDigest()),/VALIDATORS_CHANGED/);
  let calls=0;
  const validators=new OfficeValidators(f.dir,f.store,f.providerV2.git,async()=>{
    calls++;if(calls===1)throw Error('private test details');
    const ok=calls>=3;
    return [{id:'wiki',status:ok?'PASSED':'FAILED',errors:ok?0:1,warnings:0,issues:[]}];
  });
  const flow=new DocumentWorkflow(f.store,f.providerV2,f.binding,f.instance,f.blobs,f.flow.publisher,Date.now,undefined,undefined,validators);
  const {request:id}=await f.submit({policyHash:policyHash(f.binding.policy)});
  await flow.register(id,()=>{});await flow.take(id,f.store.get(id)!.sequence,f.actor('chief'));
  const current=()=>f.store.get(id)!;
  const entry=async(value:string)=>{
    const digest=fingerprint(value);
    flow.upload(id,current().sequence,f.actor('writer-1'),{digest,bytes:value.length,offset:0,base64:Buffer.from(value).toString('base64')});
    return {path:'pages/one.md',operation:'create' as const,before:null,after:digest,bytes:value.length};
  };
  const draft=await entry('First');
  await assert.rejects(flow.stageChanges(id,current().sequence,f.actor('writer-1'),[{...draft,path:REGISTRY}]),/DOCUMENT_PATH_FORBIDDEN/);
  await flow.stageChanges(id,current().sequence,f.actor('writer-1'),[draft]);
  const attest=(actor:string)=>flow.attest(id,current().sequence,f.actor(actor),'Individual review');
  const write=async()=>{await attest('writer-1');await attest('writer-2');};
  await write();
  await assert.rejects(attest('analyst-1'),/VALIDATOR_WIKI_ERROR/);
  await assert.rejects(attest('analyst-1'),/VALIDATOR_WIKI_FAILED/);
  await assert.rejects(validators.evaluate(current(),'chief','manual','other'),/VALIDATOR_DISABLED/);
  assert.equal(current().approvals.length,2);
  await flow.stageChanges(id,current().sequence,f.actor('writer-1'),[await entry('Next')],'Repair');
  await write();await attest('analyst-1');await attest('analyst-2');
  assert.equal(calls,3);
  assert.equal((f.store.db.prepare("SELECT count(*) n FROM events WHERE kind='wiki-validation'").get() as any).n,4);
});
