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
  const publisher=new SshPublisher({id:'synthetic',host:'target.invalid',user:'publisher',port:22,keyFile:'/private/key',knownHostsFile:'/private/known',remote:'https://forgejo.invalid/test/documents.git',branch:'main'},async(command:any)=>{
    if(command.operation==='inspect')return {version:1,target:'synthetic',instance:f.instance,office:f.binding.id,repositoryId:1,remote:'https://forgejo.invalid/test/documents.git',branch:'main',exclusive:'dedicated-owner',head:merged&&published?merge:base,
      scopeDigest:fingerprint(canonical({allowed:p.allowed,protected:p.protected,maxFiles:p.maxFiles,maxFileBytes:p.maxFileBytes,maxTotalBytes:p.maxTotalBytes}))};
    if(broken)throw Error('TARGET_UNAVAILABLE');const j=command.job;if(command.operation==='verify')assert.equal(published,true);published=true;
    const body={version:1,target:j.target,request:j.request,revision:j.revision,attempt:j.attempt,base:j.base,merge:j.merge,changeSet:j.changeSet,files:j.files.map((file:any)=>({path:file.path,sha256:file.after})),verifiedAt:Date.now()};return {...body,digest:fingerprint(canonical(body))};
  });
  const blobs=new DocumentBlobs(path.join(f.dir,'blobs')),flow=new DocumentWorkflow(f.store,provider,f.binding,f.instance,blobs,publisher);
  const actor=(id:string)=>f.actor(id,id==='chief'?'chief':id.startsWith('writer')?'writer':id.startsWith('analyst')?'analyst':'editor');
  return {...f,base,sha,merge,flow,actor,blobs,setBroken:(v:boolean)=>broken=v,providerV2:provider};
}
test('multi-file ten-person review, editor PR, rejection same issue and automatic publication before chief completion',async t=>{
  const f=fixture(t),receipt=await f.submit({policyHash:policyHash(f.binding.policy)}),id=receipt.request;
  const run=async(operation:string,who='chief',args?:any)=>{
    const r=f.store.get(id)!,a=f.actor(who);switch(operation){
      case 'take':return f.flow.take(id,r.sequence,a);case 'attest':return f.flow.attest(id,r.sequence,a,'Verified current SHA against synthetic source');
      case 'final-pr':return f.flow.finalPr(id,r.sequence,a);case 'approve':return f.flow.approve(id,r.sequence,a);case 'merge':return f.flow.merge(id,r.sequence,a);
      case 'reject':return f.flow.reject(id,r.sequence,a);case 'stage':return f.flow.stageChanges(id,r.sequence,a,args);
    }
  };
  await f.flow.register(id,()=>{});await run('take');
  const stage=async()=>{const r=f.store.get(id)!,content='# Synthetic page\n',digest=fingerprint(content);
    f.flow.upload(id,r.sequence,f.actor('writer-1'),{digest,bytes:Buffer.byteLength(content),offset:0,base64:Buffer.from(content).toString('base64')});
    return run('stage','writer-1',[{path:'pages/one.md',operation:'create',before:null,after:digest,bytes:Buffer.byteLength(content)}]);};
  await stage();await assert.rejects(run('final-pr','chief'),/FORBIDDEN/);await assert.rejects(run('final-pr','editor-1'),/REVIEWS_REQUIRED/);
  const review=async()=>{for(const role of ['writer','analyst','editor'])for(let n=1;n<=2;n++)await run('attest',role+'-'+n);};
  await review();await run('final-pr','editor-1');const issue=f.store.get(id)!.issue!.issueId;await run('reject');
  assert.equal(f.store.get(id)!.issue!.issueId,issue);assert.equal(f.store.get(id)!.attempt,2);assert.equal(f.store.get(id)!.changes,undefined);
  await stage();await assert.rejects(run('final-pr','editor-1'),/REVIEWS_REQUIRED/);await review();await run('final-pr','editor-1');await assert.rejects(run('merge'),/CHIEF_APPROVAL_REQUIRED/);
  await run('approve');await run('merge');let r=f.store.get(id)!;assert.equal(r.publication!.state,'pending');assert.equal(r.issue!.state,'open');
  assert.equal(f.store.effects(id).filter(e=>e.operation==='publish'&&e.state==='prepared').length,1);
  await assert.rejects(f.flow.complete(id,r.sequence,f.actor('chief')),/DELIVERY_NOT_ATTESTED/);
  f.setBroken(true);await assert.rejects(f.flow.publish(id,()=>{}),/TARGET_UNAVAILABLE/);r=f.store.get(id)!;assert.equal(r.issue!.state,'open');assert.equal(r.publication!.state,'blocked');
  f.setBroken(false);await f.flow.publish(id,()=>{});r=f.store.get(id)!;assert.equal(r.delivery,undefined);
  await f.flow.deliver(id,r.sequence,f.actor('chief'),{'valid Markdown':'pages/one.md SHA256 and target receipt verified'});r=f.store.get(id)!;
  await f.flow.complete(id,r.sequence,f.actor('chief'));r=f.store.get(id)!;
  assert.equal(requestCompletion(r,f.binding,{facts:r.issue,freshness:'current'}).state,'completed');
  assert.equal(f.provider.prs.length,2);assert.equal(f.provider.prs[0].state,'closed');
  assert.equal(readdirSync(f.blobs.root).length,0,'Only transient upload buffers are retired after verified completion');
  const proofs=f.store.db.prepare("SELECT kind,payload FROM events WHERE request_id=? AND kind IN ('rejected-document-proof','document-review-proof','completed-document-proof')").all(id) as {kind:string;payload:string}[];
  assert.equal(proofs.filter(e=>e.kind==='document-review-proof').length,12);assert.ok(proofs.some(e=>e.kind==='rejected-document-proof'&&JSON.parse(e.payload).changes.sha));assert.ok(proofs.some(e=>e.kind==='completed-document-proof'&&JSON.parse(e.payload).publication.receipt.digest));
  const service=new OfficeRequests(f.instance,f.authority,[f.binding],f.providerV2,f.store,OPEN_TEST_GATES,()=>100,undefined,()=>f.flow);
  const identity=await service.call('identity',{},f.caller) as any;assert.equal(identity.artifact.format,'per-office-policy');assert.equal(identity.artifact.path,undefined);assert.equal(identity.artifactsByProfile['tracker-documentation-v2'].publication,'verified-git-target');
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
    return f.flow.stageChanges(id,r.sequence,f.actor('writer-1'),[{path:'pages/one.md',operation:'create',before:null,after:digest,bytes:Buffer.byteLength(value)}]);};
  await stage('# First\n');await assert.rejects(f.flow.attest(id,f.store.get(id)!.sequence,f.actor('analyst-1'),'Premature analysis'),/PRIOR_REVIEWS_REQUIRED/);
  const review=async()=>{for(const role of ['writer','analyst','editor'])for(let n=1;n<=2;n++)await f.flow.attest(id,f.store.get(id)!.sequence,f.actor(role+'-'+n),'Verified current SHA');};
  await review();const old=f.store.get(id)!.changes!.sha;await stage('# Second\n');assert.notEqual(f.store.get(id)!.changes!.sha,old);assert.equal(f.store.get(id)!.approvals.length,0);
  await assert.rejects(f.flow.finalPr(id,f.store.get(id)!.sequence,f.actor('editor-1')),/REVIEWS_REQUIRED/);await review();await f.flow.finalPr(id,f.store.get(id)!.sequence,f.actor('editor-1'));
  let r=f.store.get(id)!;await f.service.call('clarify',{office:f.binding.id,request:id,text:'Keep the original title',sequence:r.sequence,key:'clarification-1'},f.caller);
  const effect=f.store.effects(id).find(e=>e.operation==='clarify')!;await f.flow.syncClarification(id,effect.id,()=>{});
  const close=f.providerV2.closePr.bind(f.providerV2);let lose=true;f.providerV2.closePr=async(...args)=>{await close(...args);if(lose){lose=false;throw Error('CLOSE_RESPONSE_LOST');}};
  await assert.rejects(f.flow.revise(id,f.store.get(id)!.sequence,f.actor('chief')),/CLOSE_RESPONSE_LOST/);await f.flow.recover(id,who=>f.actor(who));
  r=f.store.get(id)!;assert.equal(r.revision,2);assert.equal(r.attempt,2);assert.equal(r.execution,'working');assert.equal(r.changes,undefined);assert.equal(r.pr,undefined);assert.equal(r.approvals.length,0);assert.equal(f.provider.prs[0].state,'closed');assert.equal(f.provider.issues.length,1);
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
  await f.flow.stageChanges(id,f.store.get(id)!.sequence,f.actor('writer-1'),[file]);assert.equal(f.store.get(id)!.approvals.length,0);assert.equal(f.store.get(id)!.attempt,2);
});
