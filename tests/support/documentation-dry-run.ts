/** Reproducible deterministic integration; actual agent acceptance is a separate run. */
import {readFileSync,writeFileSync,mkdirSync,appendFileSync} from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {documentationEnvironment,DOC_QA,writePrivate} from './documentation-environment.js';
import {RequestStore} from '../../src/server/requests/store.js';
import {RequestAuthority,grantFile,fingerprint} from '../../src/server/requests/security.js';
import {OfficeRequests} from '../../src/server/requests/service.js';
import {DocumentWorkflow} from '../../src/server/requests/document-workflow.js';
import {RequestExecutors} from '../../src/server/requests/executors.js';
import {listenRequests} from '../../src/server/requests/http.js';
import {policyHash} from '../../src/server/requests/policy.js';
import {requestCompletion} from '../../src/server/requests/completion.js';
const sdk=new URL('../../bin/office-ingress/node_modules/@modelcontextprotocol/sdk/dist/esm/',import.meta.url);
const {Client}=await import(new URL('client/index.js',sdk).href),{StreamableHTTPClientTransport}=await import(new URL('client/streamableHttp.js',sdk).href);
const {startAdapter}=await import('../../bin/office-ingress/server.mjs');
const status=(stage:string,extra:object={})=>writePrivate(path.join(DOC_QA,'dry-run-status.json'),{stage,at:Date.now(),...extra});
let environment:Awaited<ReturnType<typeof documentationEnvironment>>,store:RequestStore|undefined,client:any,adapter:any,listener:any,flow:DocumentWorkflow,service:OfficeRequests,executors:RequestExecutors,leased=false;
try{
  status('provisioning');environment=await documentationEnvironment();let e=environment;
  const file=path.join(e.cfg.dataDir,'requests/operations.sqlite3');
  const boot=async()=>{
    store=new RequestStore(file,e.f.instance);await e.fence.claim();leased=true;await e.provider.auditLedger(e.binding,store);
    flow=new DocumentWorkflow(store,e.provider,e.binding,e.f.instance,e.blobs,e.publisher);
    const authority=new RequestAuthority(e.f.instance,()=>grantFile(e.grantFile));
    service=new OfficeRequests(e.f.instance,authority,[e.binding],e.provider,store,{providerFence:true,providerGuards:true,allIngresses:true,recovery:true,policyMapping:true,distribution:true},Date.now,{version:'deterministic-harness-only',commit:null},()=>flow);
    executors=new RequestExecutors(store,[e.binding],()=>flow,()=>e.people,(id,office)=>office===e.binding.id&&e.ids.includes(id),row=>authority.receipt(row));
    const dir=path.join(e.cfg.dataDir,'request-gateway');mkdirSync(dir,{recursive:true,mode:0o700});
    listener=await listenRequests(service,path.join(dir,'requests.sock'));adapter=startAdapter({socket:path.join(dir,'requests.sock'),port:53420});await new Promise<void>(r=>adapter.once('listening',r));
    client=new Client({name:'documentation-deterministic-dry-run',version:'1'},{capabilities:{}});
    await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:53420/mcp'),{requestInit:{headers:{Authorization:'Bearer '+e.access.token,'X-AOP-Instance':e.f.instance,'X-AOP-Contract':'1'}}}));
  };
  const stop=async()=>{await client?.close();client=undefined;if(adapter){adapter.closeAllConnections?.();await new Promise<void>(r=>adapter.close(()=>r()));adapter=undefined;}if(listener){await new Promise<void>(r=>listener.close(()=>r()));listener=undefined;}
    await executors?.stop();await service?.stop();if(leased){await e.fence.release(true);leased=false;}store?.close();store=undefined;};
  const run=process.env.AOP_DOC_RUN??'v1';assert.match(run,/^[a-z0-9-]{1,40}$/);const backup=path.join(e.cfg.dataDir,'requests/pre-dry-run-'+run+'.sqlite3');
  await boot();await store!.backup(backup);
  const tool=async(name:string,args:object)=>{const response=await client.callTool({name,arguments:args});assert.ok(!response.isError,JSON.stringify(response.content));return response.structuredContent;};
  const policy=await tool('office_policy',{office:e.binding.id});assert.equal(policy.policy.hash,policyHash(e.binding.policy));
  const criteria=['Two synthetic Markdown pages and index are coherent','Rejected PR is closed and the same issue is reworked','Physical target publication is verified before completion'];
  const input={office:e.binding.id,title:'Synthetic documentation multi-file dry run '+run,criteria,key:'documentation-dry-run-'+run,policyHash:policy.policy.hash};
  const received=await tool('office_submit',input),id=received.request;assert.equal((await tool('office_submit',input)).request,id);
  await flow.register(id,()=>{});let row=store!.get(id)!;
  await tool('office_clarify',{office:e.binding.id,request:id,text:'All content must be explicitly fictitious.',sequence:row.sequence,key:'dry-run-clarification-v1'});
  const clarification=store!.effects(id).find(effect=>effect.operation==='clarify')!;await flow.syncClarification(id,clarification.id,()=>{});
  const call=async(index:number,operation:string,args:object={})=>{const r=store!.get(id)!;
    try{const result=await executors.call(e.ids[index],e.binding.id,{operation,request:id,sequence:r.sequence,arguments:args});appendFileSync(path.join(DOC_QA,'dry-run-audit.jsonl'),JSON.stringify({at:Date.now(),worker:e.ids[index],operation,sequence:r.sequence,outcome:'ok'})+'\n');return result;}
    catch(error){appendFileSync(path.join(DOC_QA,'dry-run-audit.jsonl'),JSON.stringify({at:Date.now(),worker:e.ids[index],operation,sequence:r.sequence,outcome:'error',error:error instanceof Error?error.message:'error'})+'\n');throw error;}};
  await call(0,'take');for(let i=1;i<10;i++)await call(0,'delegate',{worker:e.ids[i]});
  let source=await call(1,'source-read',{file:'indexes/Home.md'}),index=source.content;
  while(source.next!==null){source=await call(1,'source-read',{file:'indexes/Home.md',offset:source.next});index+=source.content;}
  const firstFiles=new Map<string,any>();
  const stage=async(attempt:number)=>{
    const files=[];
    for(const [name,value]of [['indexes/Home.md',index+'\n## Synthetic run '+run+'\n- [A](../pages/chain-a.md)\n- [B](../pages/chain-b.md)\n'],['pages/chain-a.md','# Fictional page A\nSynthetic LXC 101, run '+run+', revision '+attempt+'. No real infrastructure is described.\n'+('é 🧪 文 — fictional only\n'.repeat(1000))],['pages/chain-b.md','# Fictional page B\nSynthetic operational example, run '+run+'. No real data or credentials.\n']] as const){
      if(attempt===2&&name!=='pages/chain-a.md'){files.push(firstFiles.get(name));continue;}
      const bytes=Buffer.from(value);let written:any;
      for(let offset=0;offset<bytes.length;){let end=Math.min(offset+16000,bytes.length);while(end<bytes.length&&(bytes[end]&0xc0)===0x80)end--;
        written=await call(1,'write-document',{file:name,key:run+'-attempt-'+attempt,offset,content:bytes.subarray(offset,end).toString('utf8'),final:end===bytes.length});assert.equal(written.received,end);offset=end;}
      assert.equal(written.entry.after,fingerprint(value));files.push(written.entry);if(attempt===1)firstFiles.set(name,written.entry);
    }
    await call(1,'stage-changes',{files,...(attempt>1?{reason:'Address first review of page A'}:{})});let text='',chunk:any={next:0};while(chunk.next!==null){chunk=await call(4,'source-read',{file:'pages/chain-a.md',proposed:true,offset:chunk.next});text+=chunk.content;}
    assert.equal(fingerprint(text),files.find(f=>f.path==='pages/chain-a.md').after);
    for(let i=1;i<10;i++)await call(i,'attest',{evidence:'Verified exact current SHA, synthetic sources, links and scope; '+e.people[i].role});
  };
  status('first-attempt',{request:id});await stage(1);await call(7,'final-pr');row=store!.get(id)!;const firstPr=row.pr!.id,issueId=row.issue!.issueId;
  await call(0,'reject');await stage(2);await call(7,'final-pr');assert.equal(store!.get(id)!.issue!.issueId,issueId);await call(0,'approve');
  const beforeMerge=path.join(e.cfg.dataDir,'requests/pre-merge-'+run+'.sqlite3');await store!.backup(beforeMerge);
  for(let n=0;;n++){try{await call(0,'merge');break;}catch(error){if(n>=10||!(error instanceof Error)||error.message!=='PROVIDER_MERGE_NOT_READY')throw error;await new Promise(r=>setTimeout(r,2000));}}
  row=store!.get(id)!;assert.equal(row.issue!.state,'open');assert.equal(row.publication!.state,'pending');
  status('restart-after-merge',{request:id});await stop();e=await documentationEnvironment();environment=e;await boot();
  assert.equal((await tool('office_submit',input)).request,id);assert.equal(store!.effects(id).filter(effect=>effect.operation==='publish').length,1);
  store!.db.exec("CREATE TRIGGER fail_publication_save BEFORE UPDATE ON requests BEGIN SELECT RAISE(ABORT,'SIMULATED_PUBLICATION_SAVE_FAILURE'); END;");
  await assert.rejects(flow.publish(id,()=>{}),/SIMULATED_PUBLICATION_SAVE_FAILURE/);store!.db.exec('DROP TRIGGER fail_publication_save');
  const proof=await e.publisher.apply('verify',e.binding,e.f.instance,store!.get(id)!);assert.equal(proof.merge,row.publication!.merge);
  status('reconcile-after-receiver-receipt',{request:id});await flow.publish(id,()=>{});row=store!.get(id)!;assert.equal(row.publication!.receipt!.digest,proof.digest);assert.equal(row.issue!.state,'open');
  await call(0,'deliver',{evidence:Object.fromEntries(criteria.map(c=>[c,'Verified files and physical target receipt '+proof.digest]))});await call(0,'complete');
  const completed=await tool('office_delivery',{office:e.binding.id,request:id});assert.equal(completed.completion.state,'completed');assert.equal(completed.delivery.changes.files.length,3);assert.equal(completed.delivery.publication.receipt.digest,proof.digest);
  for(const file of completed.delivery.changes.files){let offset=0;const chunks:Buffer[]=[];for(;;){const downloaded=await tool('office_delivery',{office:e.binding.id,request:id,file:file.path,offset});
    assert.equal(downloaded.file.offset,offset);chunks.push(Buffer.from(downloaded.file.base64,'base64'));if(downloaded.file.next===null)break;assert.ok(downloaded.file.next>offset);offset=downloaded.file.next;}
    const bytes=Buffer.concat(chunks);assert.equal(bytes.length,file.bytes);assert.equal(fingerprint(bytes.toString('utf8')),file.after);}
  const old=new RequestStore(backup,e.f.instance,true);try{await assert.rejects(e.provider.auditLedger(e.binding,old),/RESTORE_WOULD_FORGET_REQUEST/);}finally{old.close();}
  const stale=new RequestStore(beforeMerge,e.f.instance,true);try{await assert.rejects(e.provider.auditLedger(e.binding,stale),/CLOSED_WITHOUT_ATTESTED_DELIVERY|RECOVERY_REQUIRED|RESTORE_WOULD_FORGET_MERGE/);}finally{stale.close();}
  const first=await e.provider.prState(e.binding,firstPr);assert.equal(first.state,'closed');assert.equal(first.merged,false);
  writePrivate(path.join(DOC_QA,'dry-run-evidence.json'),{kind:'deterministic executor integration, not real LLM agents',request:id,issueId,firstPr,final:completed,workerIds:e.ids,restartAfterMerge:true,publicationSaveFailureRecovered:true,oldLedgerRestoreBlocked:true,sameRequestPreMergeRestoreBlocked:true,largeUnicodeChunks:true,unchangedReworkBytesFromGit:true,existingIndexLinksPreserved:true});
  status('done',{request:id,completion:completed.completion.state});await stop();
}catch(error){status('failed',{error:error instanceof Error?error.message:'error'});process.exitCode=1;}
finally{
  await client?.close().catch(()=>{});adapter?.closeAllConnections?.();adapter?.close();listener?.close();
  if(store?.db.open){const uncertain=store.db.prepare("SELECT id FROM effects WHERE operation NOT IN ('notify-chief','publish') AND state IN ('started','uncertain') LIMIT 1").get();if(leased&&!uncertain)await environment!.fence.release(true).catch(()=>{});store.close();}
}
