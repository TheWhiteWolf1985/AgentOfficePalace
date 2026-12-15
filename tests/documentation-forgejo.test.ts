import assert from 'node:assert/strict';
import {test} from 'node:test';
import path from 'node:path';
import {forgejoRequestFixture} from './support/forgejo-request-fixture.js';
import {OPEN_TEST_GATES,requestFixture} from './support/request-fixture.js';
import {ForgejoFence,privateGitEnvironment} from '../src/server/requests/fence.js';
import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {RequestStore} from '../src/server/requests/store.js';
import {RequestNotifications,queueChiefReview,queueChiefRework} from '../src/server/requests/notifications.js';
import {RequestExecutors} from '../src/server/requests/executors.js';
import {ForgejoProtection} from '../src/server/requests/protection.js';
import {DocumentGit} from '../src/server/requests/document-git.js';
import {DocumentProvider} from '../src/server/requests/document-provider.js';
import {DocumentWorkflow} from '../src/server/requests/document-workflow.js';
import {DocumentBlobs} from '../src/server/requests/document-blobs.js';
import {SshPublisher} from '../src/server/requests/publisher.js';
import {fingerprint,canonical} from '../src/server/requests/security.js';
import {policyHash} from '../src/server/requests/policy.js';
import {DocumentValidator} from '../src/server/requests/document-validation.js';
import {SOURCE_REGISTRY} from '../src/server/requests/changes.js';
import type {DocumentationPolicy} from '../src/server/requests/contract.js';
import {OfficeRequests} from '../src/server/requests/service.js';

test('real Forgejo multi-file editor/chief identities, protected merge, response-loss reconciliation and rework',{
  skip:!process.env.AOP_REQUEST_TEST_FORGEJO_ADMIN,timeout:240_000},async t=>{
  const remote=await forgejoRequestFixture(),f=requestFixture(t);let fence:ForgejoFence|undefined,restarted:RequestStore|undefined;
  try{
    const qualification=process.env.AOP_REQUEST_TEST_WIKI_FIXTURE;
    const fixture=qualification?JSON.parse(readFileSync(qualification,'utf8')):undefined;
    const validator=fixture?new DocumentValidator(fixture.program,fixture.pins,fixture.digest):undefined;
    const registry='{"sources":[{"id":"S1","pages":[]},{"id":"unrelated","pages":["pages/untouched.md"]}]}\n';
    const chief=await remote.createActor('chief'),editor=await remote.createActor('editor');
    for(const user of [chief,editor])await remote.api('/repos/'+remote.full+'/collaborators/'+user.login,'PUT',{permission:'write'},remote.ownerAuth);
    const chiefToken=await remote.token(chief,['write:repository','write:issue']),editorToken=await remote.token(editor,['write:repository','write:issue']);
    for(const [file,content]of [['pages/old.md','# Original\n'],['indexes/Home.md','# Index\n'],['sources/facts.md','# Synthetic facts\n']])
      await remote.api('/repos/'+remote.full+'/contents/'+file,'POST',{branch:'main',message:'Synthetic seed',content:Buffer.from(content).toString('base64')},remote.ownerAuth);
    if(fixture)for(const [file,content] of Object.entries<string>({...fixture.sources,[SOURCE_REGISTRY]:registry}))
      await remote.api('/repos/'+remote.full+'/contents/'+file,'POST',{branch:'main',message:'Synthetic wiki qualification',content:Buffer.from(content).toString('base64')},remote.ownerAuth);
    const binding=f.binding;Object.assign(binding,{server:remote.server,repository:remote.full,repositoryId:remote.repo.id});
    binding.policy.publication='verified-git-target';const p:DocumentationPolicy=binding.policy.documentation={version:1 as const,target:'synthetic',allowed:['pages/','indexes/'],protected:['pages/private/'],sources:['sources/'],reviewers:{writing:2,analysis:2,editing:2},maxFiles:32,maxFileBytes:1048576,maxTotalBytes:4194304};
    if(validator){
      p.validation={id:'synthetic-wiki-checkers',digest:validator.digest};
      p.sourceRegistry={format:'wiki-source-pages-v1',path:SOURCE_REGISTRY,sourceIds:['S1']};
    }
    binding.policy.issueLabels={prefix:'phase:',intake:'phase:intake',writing:'phase:writing',analysis:'phase:analysis',
      editing:'phase:editing',approval:'phase:approval',publication:'phase:publication',blocked:'blocked'};
    for(const label of Object.values(binding.policy.issueLabels).filter(name=>name!==binding.policy.issueLabels!.prefix))
      await remote.api('/repos/'+remote.full+'/labels','POST',{name:label,color:'335588'},remote.ownerAuth);
    const identity={server:remote.server,repository:remote.full,login:remote.controller.login,token:()=>remote.controllerToken,ca:process.env.NODE_EXTRA_CA_CERTS};
    fence=new ForgejoFence(path.join(f.dir,'owner.git'),identity,f.instance,binding.repositoryId,1);await fence.provision();await remote.protectDocumentation(chief.login,[editor.login]);
    const protection=new ForgejoProtection(remote.server,()=>remote.auditToken,remote.controller.login,remote.owner.login,undefined,undefined,{chief:chief.login,editors:[editor.login]});
    await protection.assert(binding);await fence.claim();
    const clone=new ForgejoFence(path.join(f.dir,'clone-owner.git'),identity,f.instance,binding.repositoryId,1);
    await assert.rejects(clone.claim(),/OWNER_/);await fence.assert();
    const foreign=new ForgejoFence(path.join(f.dir,'foreign-owner.git'),identity,'other-instance',binding.repositoryId,1);
    await assert.rejects(foreign.claim(),/OWNER_/);await fence.assert();
    let lose=true,mergePosts=0,staleMergeObservation=false;let stalePull:Record<string,unknown>|undefined;
    const fetcher:typeof fetch=async(url,init)=>{
      const response=await fetch(url,init),pathname=new URL(String(url)).pathname;
      if(lose&&init?.method==='POST'&&pathname.endsWith('/pulls')){lose=false;await response.body?.cancel();throw Error('SIMULATED_RESPONSE_LOSS');}
      if(response.ok&&init?.method==='POST'&&pathname.endsWith('/merge')){mergePosts++;staleMergeObservation=true;}
      if(response.ok&&init?.method==='GET'&&/\/pulls\/\d+$/.test(pathname)){
        if(staleMergeObservation&&stalePull){
          staleMergeObservation=false;await response.body?.cancel();return Response.json(stalePull);
        }
        stalePull=await response.clone().json();
      }
      return response;
    };
    const gitDir=path.join(f.dir,'requests');mkdirSync(gitDir,{mode:0o700});
    const git=new DocumentGit(path.join(gitDir,'documents.git'),identity),provider=new DocumentProvider(remote.server,()=>remote.controllerToken,async b=>{await protection.assert(b);await fence!.assert();},git,
      ()=>[{worker:'chief',login:chief.login,role:'chief',password:()=>chief.password},{worker:'editor-1',login:editor.login,role:'editor',password:()=>editor.password}],fetcher);
    const base=await provider.head(binding);
    const scope={allowed:p.allowed,protected:p.protected,maxFiles:p.maxFiles,maxFileBytes:p.maxFileBytes,maxTotalBytes:p.maxTotalBytes,...(p.sourceRegistry?{sourceRegistry:p.sourceRegistry}:{})};
    const publisher=new SshPublisher({id:'synthetic',host:'target.invalid',port:22,user:'publisher',keyFile:'/private/key',knownHostsFile:'/private/known',remote:git.remote,branch:'main'},async()=>({version:1,target:p.target,instance:f.instance,office:binding.id,repositoryId:binding.repositoryId,remote:git.remote,branch:'main',head:base,exclusive:'dedicated-owner',scopeDigest:fingerprint(canonical(scope))}));
    const flow=new DocumentWorkflow(f.store,provider,binding,f.instance,new DocumentBlobs(path.join(f.dir,'blobs')),publisher,Date.now,validator);
    const receipt=await f.submit({policyHash:policyHash(binding.policy)}),id=receipt.request;await flow.register(id,()=>{});let row=f.store.get(id)!;
    await flow.take(id,row.sequence,f.actor('chief','chief'));
    const role=(id:string)=>id==='chief'?'chief':id.startsWith('writer')?'writer':id.startsWith('analyst')?'analyst':'editor';
    const actor=(id:string)=>f.actor(id,role(id));
    const stage=async(citation=true,source='S1')=>{const r=f.store.get(id)!,content=validator?
      '---\ntipo: "procedura"\nfonti: '+JSON.stringify([source])+'\n---\n# Updated 🧪\n'+(citation?'[[sources/facts]]\n':''):'# Updated 🧪\n',digest=fingerprint(content),
      index=(validator?'---\ntipo: "indice"\nfonti: []\n---\n':'')+'# Index updated\n',indexHash=fingerprint(index);
      for(const [hash,value]of [[digest,content],[indexHash,index]])flow.upload(id,r.sequence,actor('writer-1'),{digest:hash,bytes:Buffer.byteLength(value),offset:0,base64:Buffer.from(value).toString('base64')});
      return flow.stageChanges(id,r.sequence,actor('writer-1'),[{path:'pages/old.md',operation:'update',before:fingerprint('# Original\n'),after:digest,bytes:Buffer.byteLength(content)},{path:'indexes/Home.md',operation:'update',before:fingerprint('# Index\n'),after:indexHash,bytes:Buffer.byteLength(index)}],r.changes?'Correct the citation':r.attempt>1?'Review after first PR':undefined);};
    const review=async()=>{for(const r of ['writer','analyst','editor'])for(let n=1;n<=2;n++)await flow.attest(id,f.store.get(id)!.sequence,actor(r+'-'+n),'Verified all current change-set files against the synthetic source');};
    if(validator){
      await assert.rejects(stage(true,'unrelated'),/DOCUMENT_SOURCE_REGISTRY_UNAVAILABLE/);
      assert.equal(f.store.get(id)!.changes,undefined);
      await stage(false);
      const proposed=f.store.get(id)!;
      assert.equal(proposed.changes!.files.find(file=>file.path===SOURCE_REGISTRY)?.operation,'update');
      await assert.rejects(flow.source(id,actor('editor-1'),{file:SOURCE_REGISTRY}),/DOCUMENT_PATH_FORBIDDEN/);
      const report=await flow.checkProposal(id,proposed.sequence,actor('editor-1'));
      assert.equal(report.passed,false);
      assert.match(report.checks[0].messages[0],/visible citation missing/);
    }
    await stage();await review();await assert.rejects(flow.finalPr(id,f.store.get(id)!.sequence,actor('editor-1')),/SIMULATED_RESPONSE_LOSS/);
    await flow.recover(id,(who)=>actor(who));row=f.store.get(id)!;const firstPr=row.pr!.id;
    const alert=f.store.effects(id).filter(e=>e.operation==='notify-chief'&&JSON.parse(e.payload).action==='review');
    assert.equal(alert.length,1);assert.equal(JSON.parse(alert[0].payload).pr,firstPr);
    assert.equal(queueChiefReview(f.store,binding,id),false,'Recovering response loss does not duplicate the chief handoff');
    assert.equal((await remote.api('/repos/'+remote.full+'/pulls?state=all')).length,1);
    const firstPull=await provider.prState(binding,firstPr);
    assert.equal(firstPull.user.login,editor.login);
    assert.match(firstPull.body,new RegExp('Issue #'+row.issue!.number+'\\b'));
    assert.match(firstPull.body,/Review evidence SHA256/);
    if(validator){
      const executor=new RequestExecutors(f.store,[binding],()=>flow,()=>[{id:'chief',office:binding.id,role:'chief'}],()=>true);
      const read:any=await executor.call('chief',binding.id,{operation:'read',request:id});
      assert.equal(read.documentValidation.passed,true);
      assert.equal(read.documentValidation.sha,row.changes!.sha);
      assert.equal(read.documentValidation.base,base);
      assert.deepEqual(read.documentValidation.checks.map((check:any)=>check.newFindings),[0,0,0]);
      assert.deepEqual(await flow.checkProposal(id,row.sequence,actor('chief')),read.documentValidation);
    }
    for(const token of [remote.controllerToken,chiefToken,editorToken,...remote.actorTokens]){
      const denied=await remote.raw('/repos/'+remote.full+'/pulls/'+firstPr+'/merge','POST',{Do:'merge',head_commit_id:row.changes!.sha},'token '+token);assert.equal(denied.ok,false,'Non-chief merge must be denied');
    }
    for(const token of [remote.controllerToken,chiefToken,editorToken]){
      const denied=await remote.raw('/repos/'+remote.full+'/contents/pages/forbidden.md','POST',{branch:'main',message:'must fail',content:Buffer.from('forbidden').toString('base64')},'token '+token);assert.equal(denied.ok,false,'Protected main must reject direct writes');
    }
    await assert.rejects(flow.reject(id,row.sequence,actor('chief')),/REJECTION_REASON_REQUIRED/);
    await flow.reject(id,row.sequence,actor('chief'),'Revise the test wording.');assert.equal((await provider.prState(binding,firstPr)).state,'closed');
    const notes=await remote.api('/repos/'+remote.full+'/issues/'+row.issue!.number+'/comments');
    assert.equal(notes.filter((note:{body:string})=>note.body.includes('Revise the test wording.')).length,1);
    const rework=f.store.get(id)!;
    assert.equal(rework.issue!.issueId,row.issue!.issueId);
    assert.equal(flow.documentValidation(rework),undefined,'Old checker proof cannot be presented for rework');
    assert.equal(flow.reworkDraft(rework)?.sha,row.changes!.sha);
    assert.equal(flow.reworkDraft(rework)?.closedPR,firstPr);
    const oldDraft:any=await flow.source(id,actor('writer-1'),{file:'pages/old.md',rework:true});
    assert.match(oldDraft.content,/# Updated/);
    await assert.rejects(flow.source(id,actor('writer-1'),{file:SOURCE_REGISTRY,rework:true}),/REWORK_FILE_NOT_AVAILABLE/);
    const alerts=f.store.effects(id).filter(e=>e.operation==='notify-chief'&&JSON.parse(e.payload).action==='rework');
    assert.equal(alerts.length,1);assert.equal(queueChiefRework(f.store,binding,id),false);
    await stage();await review();await flow.finalPr(id,f.store.get(id)!.sequence,actor('editor-1'));
    await flow.approve(id,f.store.get(id)!.sequence,actor('chief'));
    try { await flow.merge(id,f.store.get(id)!.sequence,actor('chief')); }
    catch(error) {
      const current=f.store.get(id)!;
      const observed=await remote.api('/repos/'+remote.full+'/pulls/'+current.pr!.id);
      t.diagnostic(JSON.stringify({ mergePosts, merged:observed.merged, state:observed.state,
        mergeable:observed.mergeable, commitAvailable:typeof observed.merge_commit_sha==='string',
        mergerAvailable:!!observed.merged_by?.login, matchesProposed:observed.head?.sha===current.changes?.sha }));
      throw error;
    }
    row=f.store.get(id)!;
    assert.equal(mergePosts,1,'A delayed Forgejo observation must not submit another merge');
    assert.equal(row.pr!.state,'merged');assert.equal(row.publication!.state,'pending');assert.equal((await provider.issue(binding,row.issue!.number)).state,'open');
    const actual=await provider.prState(binding,row.pr!.id);assert.equal(actual.user.login,editor.login);assert.ok(actual.merged);assert.equal(actual.merged_by.login,chief.login);
    await git.verify(base,row.publication!.merge,row.changes!.files);
    // Actual receiver/Git/SQLite, with local subprocess transport (SSH transport
    // itself is unchanged and qualified separately). Do not run a receiver as root.
    if(process.platform==='linux'&&process.getuid!()!==0){
      const checkout=path.join(f.dir,'physical-target'),state=path.join(f.dir,'physical-receipts');mkdirSync(state,{mode:0o700});
      const reader=remote.actors[0],readerToken=remote.actorTokens[0],env=privateGitEnvironment({...identity,login:reader.login,token:()=>readerToken});
      for(const args of [['clone','--no-checkout',git.remote,checkout],['-C',checkout,'checkout','-B','main',base]]){
        const command=spawnSync('git',args,{env,encoding:'utf8'});assert.equal(command.status,0,command.stderr);
      }
      const tokenFile=path.join(f.dir,'reader-token');writeFileSync(tokenFile,readerToken,{mode:0o600});
      const configFile=path.join(f.dir,'receiver.json');writeFileSync(configFile,JSON.stringify({version:1,id:'synthetic',instance:f.instance,office:binding.id,repositoryId:binding.repositoryId,checkout,state,remote:git.remote,branch:'main',...scope,tokenFile,login:reader.login,caFile:process.env.NODE_EXTRA_CA_CERTS}),{mode:0o600});
      const counts={publish:0,merge:0,close:0};const mergeBy=provider.mergeBy.bind(provider),closeBy=provider.closeBy.bind(provider);
      provider.mergeBy=async(...args)=>{counts.merge++;return mergeBy(...args);};provider.closeBy=async(...args)=>{counts.close++;return closeBy(...args);};
      const physical=new SshPublisher(publisher.target,async command=>{
        if((command as any).operation==='publish')counts.publish++;
        const result=spawnSync('python3',['-I',process.env.AOP_REQUEST_TEST_RECEIVER??'deploy/publisher/receiver.py','--config',configFile],{input:JSON.stringify(command),encoding:'utf8',timeout:60000});
        assert.equal(result.status,0,result.stdout+'\n'+result.stderr);const value=JSON.parse(result.stdout);assert.equal(value.ok,true);return value.result;
      });
      let active=new DocumentWorkflow(f.store,provider,binding,f.instance,new DocumentBlobs(path.join(f.dir,'blobs')),physical,Date.now,validator);
      await active.publish(id,()=>f.authority.receipt(f.store.get(id)!));row=f.store.get(id)!;
      const persistedReceipt=JSON.stringify(row.publication!.receipt);assert.equal(counts.publish,1);counts.publish=0;
      const sent=f.store.effects(id).find(e=>e.operation==='notify-chief'&&JSON.parse(e.payload).action==='publication')!;
      new RequestNotifications(f.store,binding,{ready:()=>true,deliver:()=>true}).deliver(row,sent,()=>f.authority.receipt(row));row=f.store.get(id)!;
      const sequence=row.sequence;await fence.release(true);f.store.close();
      fence=new ForgejoFence(path.join(f.dir,'owner.git'),identity,f.instance,binding.repositoryId,1);await fence.claim();
      restarted=new RequestStore(f.file,f.instance,false,()=>100);active=new DocumentWorkflow(restarted,provider,binding,f.instance,new DocumentBlobs(path.join(f.dir,'blobs')),physical,Date.now,validator);
      const executors=new RequestExecutors(restarted,[binding],()=>active,()=>[{id:'chief',office:binding.id,role:'chief'},{id:'editor-1',office:binding.id,role:'editor'}],()=>true,r=>f.authority.receipt(r));
      const chiefActor=executors.recoveryActor('chief',binding.id,restarted.get(id)!);
      await assert.rejects(active.resumeDelivery(id,sequence,actor('editor-1'),'forbidden'),/FORBIDDEN/);
      await active.resumeDelivery(id,sequence,chiefActor,'live-resume');assert.equal((await active.resumeDelivery(id,sequence,chiefActor,'live-resume')).replay,true);
      const effect=restarted.effects(id).find(e=>JSON.parse(e.payload).action==='delivery-resume')!;let wakeups=0;
      new RequestNotifications(restarted,binding,{ready:()=>true,deliver:(_b,prompt)=>{wakeups++;assert.match(prompt,/valid Markdown/);return true;}}).deliver(restarted.get(id)!,effect,()=>f.authority.receipt(restarted!.get(id)!));
      const read:any=await executors.call('chief',binding.id,{operation:'read',request:id});assert.deepEqual(read.deliveryContract.criteria,['valid Markdown']);
      const evidence={'valid Markdown':'Verified files at '+row.changes!.sha+' and physical receipt '+row.publication!.receipt!.digest};
      await active.deliver(id,restarted.get(id)!.sequence,chiefActor,evidence);await active.deliver(id,restarted.get(id)!.sequence,chiefActor,evidence);
      await active.complete(id,restarted.get(id)!.sequence,chiefActor);await active.complete(id,restarted.get(id)!.sequence,chiefActor);
      assert.equal((await provider.issue(binding,row.issue!.number)).state,'closed');assert.equal(wakeups,1);
      assert.deepEqual(counts,{publish:0,merge:0,close:1});assert.equal(JSON.stringify(restarted.get(id)!.publication!.receipt),persistedReceipt);
      assert.equal(restarted.db.prepare("SELECT count(*) n FROM events WHERE request_id=? AND kind='chief-delivery-attested'").get(id)!.n,1);
      for(const file of row.changes!.files)assert.equal(fingerprint(readFileSync(path.join(checkout,file.path),'utf8')),file.after);
      if(validator){
        const actual=JSON.parse(readFileSync(path.join(checkout,SOURCE_REGISTRY),'utf8'));
        const expected=JSON.parse(registry);expected.sources[0].pages=['pages/old.md'];
        assert.deepEqual(actual,expected);
        assert.equal(row.publication?.receipt?.files.length,3);
        await assert.rejects(active.deliveredFile(restarted.get(id)!,SOURCE_REGISTRY,0),/DELIVERY_METADATA_ONLY/);
        const requester=new OfficeRequests(f.instance,f.authority,[binding],provider,restarted,OPEN_TEST_GATES,()=>100,undefined,()=>active);
        const delivered:any=await requester.call('delivery',{office:binding.id,request:id},f.caller);
        assert.deepEqual(delivered.delivery.metadataOnlyFiles,[SOURCE_REGISTRY]);
        assert.equal(delivered.completion.state,'completed');
        const markdown:any=await requester.call('delivery',{office:binding.id,request:id,file:'pages/old.md',offset:0},f.caller);
        assert.match(Buffer.from(markdown.file.base64,'base64').toString('utf8'),/\[\[sources\/facts\]\]/);
        t.diagnostic('Pinned wiki derivation, invalid-citation rejection, exact registry backlink, verified receipt and metadata-only access passed.');
      }
      assert.equal(restarted.get(id)!.issue!.issueId,row.issue!.issueId);
    }else t.diagnostic('Physical receiver resume qualification requires non-root Linux; provider permission/rework assertions above still ran.');
  }finally{restarted?.close();if(fence)await fence.release(true).catch(()=>{});await remote.cleanup();}
});
