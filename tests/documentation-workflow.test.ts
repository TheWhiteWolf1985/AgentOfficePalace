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
import path from 'node:path';

/** State-machine doubles only; live provider/protection/SSH qualification is separate. */
function fixture(t:any){
  const f=requestFixture(t),base='a'.repeat(40),sha='b'.repeat(40),merge='c'.repeat(40);let merged=false,broken=false,published=false;
  f.binding.policy.publication='verified-git-target';f.binding.policy.documentation={version:1,target:'synthetic',allowed:['pages/','indexes/'],protected:['pages/private/'],sources:['sources/'],reviewers:{writing:2,analysis:2,editing:2},maxFiles:32,maxFileBytes:1048576,maxTotalBytes:4194304};
  const p=f.binding.policy.documentation;
  const provider={assertOwner:f.provider.assertOwner.bind(f.provider),findIssue:f.provider.findIssue.bind(f.provider),createIssue:f.provider.createIssue.bind(f.provider),issue:f.provider.issue.bind(f.provider),
    recordNote:async()=>{},branch:async()=>'main',head:async()=>merged?merge:base,closePr:f.provider.closePr.bind(f.provider),
    git:{stage:async(_b:any,_id:any,_attempt:any,_base:any,_branch:any,files:any,content:any,author:any)=>{for(const file of files)assert.equal(fingerprint(content(file.after).toString('utf8')),file.after);return {version:1,base,sha,digest:changeDigest(base,files),files,author};}},
    openBy:async(_b:any,worker:string,s:string)=>({...await f.provider.openPr(f.binding,s,''),openedBy:worker,creator:worker+'-forgejo'}),
    approveBy:async()=>7,mergeBy:async()=>{merged=true;return merge;},closeIssue:async(_b:any,issue:any)=>{f.provider.issues.find(i=>i.number===issue.number)!.state='closed';return {...issue,state:'closed'};}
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
