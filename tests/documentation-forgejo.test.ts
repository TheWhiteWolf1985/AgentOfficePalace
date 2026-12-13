import assert from 'node:assert/strict';
import {test} from 'node:test';
import path from 'node:path';
import {forgejoRequestFixture} from './support/forgejo-request-fixture.js';
import {requestFixture} from './support/request-fixture.js';
import {ForgejoFence,privateGitEnvironment} from '../src/server/requests/fence.js';
import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {RequestStore} from '../src/server/requests/store.js';
import {RequestNotifications} from '../src/server/requests/notifications.js';
import {RequestExecutors} from '../src/server/requests/executors.js';
import {ForgejoProtection} from '../src/server/requests/protection.js';
import {DocumentGit} from '../src/server/requests/document-git.js';
import {DocumentProvider} from '../src/server/requests/document-provider.js';
import {DocumentWorkflow} from '../src/server/requests/document-workflow.js';
import {DocumentBlobs} from '../src/server/requests/document-blobs.js';
import {SshPublisher} from '../src/server/requests/publisher.js';
import {fingerprint,canonical} from '../src/server/requests/security.js';
import {policyHash} from '../src/server/requests/policy.js';

test('real Forgejo multi-file editor/chief identities, protected merge, response-loss reconciliation and rework',{
  skip:!process.env.AOP_REQUEST_TEST_FORGEJO_ADMIN,timeout:240_000},async t=>{
  const remote=await forgejoRequestFixture(),f=requestFixture(t);let fence:ForgejoFence|undefined,restarted:RequestStore|undefined;
  try{
    const chief=await remote.createActor('chief'),editor=await remote.createActor('editor');
    for(const user of [chief,editor])await remote.api('/repos/'+remote.full+'/collaborators/'+user.login,'PUT',{permission:'write'},remote.ownerAuth);
    const chiefToken=await remote.token(chief,['write:repository','write:issue']),editorToken=await remote.token(editor,['write:repository','write:issue']);
    for(const [file,content]of [['pages/old.md','# Original\n'],['indexes/Home.md','# Index\n'],['sources/facts.md','# Synthetic facts\n']])
      await remote.api('/repos/'+remote.full+'/contents/'+file,'POST',{branch:'main',message:'Synthetic seed',content:Buffer.from(content).toString('base64')},remote.ownerAuth);
    const binding=f.binding;Object.assign(binding,{server:remote.server,repository:remote.full,repositoryId:remote.repo.id});
    binding.policy.publication='verified-git-target';const p=binding.policy.documentation={version:1 as const,target:'synthetic',allowed:['pages/','indexes/'],protected:['pages/private/'],sources:['sources/'],reviewers:{writing:2,analysis:2,editing:2},maxFiles:32,maxFileBytes:1048576,maxTotalBytes:4194304};
    const identity={server:remote.server,repository:remote.full,login:remote.controller.login,token:()=>remote.controllerToken,ca:process.env.NODE_EXTRA_CA_CERTS};
    fence=new ForgejoFence(path.join(f.dir,'owner.git'),identity,f.instance,binding.repositoryId,1);await fence.provision();await remote.protectDocumentation(chief.login,[editor.login]);
    const protection=new ForgejoProtection(remote.server,()=>remote.auditToken,remote.controller.login,remote.owner.login,undefined,undefined,{chief:chief.login,editors:[editor.login]});
    await protection.assert(binding);await fence.claim();
    const clone=new ForgejoFence(path.join(f.dir,'clone-owner.git'),identity,f.instance,binding.repositoryId,1);
    await assert.rejects(clone.claim(),/OWNER_/);await fence.assert();
    const foreign=new ForgejoFence(path.join(f.dir,'foreign-owner.git'),identity,'other-instance',binding.repositoryId,1);
    await assert.rejects(foreign.claim(),/OWNER_/);await fence.assert();
    let lose=true;const fetcher:typeof fetch=async(url,init)=>{const response=await fetch(url,init);
      if(lose&&init?.method==='POST'&&String(url).endsWith('/pulls')){lose=false;await response.body?.cancel();throw Error('SIMULATED_RESPONSE_LOSS');}return response;};
    const git=new DocumentGit(path.join(f.dir,'documents.git'),identity),provider=new DocumentProvider(remote.server,()=>remote.controllerToken,async b=>{await protection.assert(b);await fence!.assert();},git,
      ()=>[{worker:'chief',login:chief.login,role:'chief',password:()=>chief.password},{worker:'editor-1',login:editor.login,role:'editor',password:()=>editor.password}],fetcher);
    const base=await provider.head(binding);
    const publisher=new SshPublisher({id:'synthetic',host:'target.invalid',port:22,user:'publisher',keyFile:'/private/key',knownHostsFile:'/private/known',remote:git.remote,branch:'main'},async()=>({version:1,target:p.target,instance:f.instance,office:binding.id,repositoryId:binding.repositoryId,remote:git.remote,branch:'main',head:base,exclusive:'dedicated-owner',scopeDigest:fingerprint(canonical({allowed:p.allowed,protected:p.protected,maxFiles:p.maxFiles,maxFileBytes:p.maxFileBytes,maxTotalBytes:p.maxTotalBytes}))}));
    const flow=new DocumentWorkflow(f.store,provider,binding,f.instance,new DocumentBlobs(path.join(f.dir,'blobs')),publisher);
    const receipt=await f.submit({policyHash:policyHash(binding.policy)}),id=receipt.request;await flow.register(id,()=>{});let row=f.store.get(id)!;
    await flow.take(id,row.sequence,f.actor('chief','chief'));
    const role=(id:string)=>id==='chief'?'chief':id.startsWith('writer')?'writer':id.startsWith('analyst')?'analyst':'editor';
    const actor=(id:string)=>f.actor(id,role(id));
    const stage=async()=>{const r=f.store.get(id)!,content='# Updated 🧪\n',digest=fingerprint(content),index='# Index updated\n',indexHash=fingerprint(index);
      for(const [hash,value]of [[digest,content],[indexHash,index]])flow.upload(id,r.sequence,actor('writer-1'),{digest:hash,bytes:Buffer.byteLength(value),offset:0,base64:Buffer.from(value).toString('base64')});
      return flow.stageChanges(id,r.sequence,actor('writer-1'),[{path:'pages/old.md',operation:'update',before:fingerprint('# Original\n'),after:digest,bytes:Buffer.byteLength(content)},{path:'indexes/Home.md',operation:'update',before:fingerprint('# Index\n'),after:indexHash,bytes:Buffer.byteLength(index)}],r.attempt>1?'Review after first PR':undefined);};
    const review=async()=>{for(const r of ['writer','analyst','editor'])for(let n=1;n<=2;n++)await flow.attest(id,f.store.get(id)!.sequence,actor(r+'-'+n),'Verified all current change-set files against the synthetic source');};
    await stage();await review();await assert.rejects(flow.finalPr(id,f.store.get(id)!.sequence,actor('editor-1')),/SIMULATED_RESPONSE_LOSS/);
    await flow.recover(id,(who)=>actor(who));row=f.store.get(id)!;const firstPr=row.pr!.id;
    assert.equal((await remote.api('/repos/'+remote.full+'/pulls?state=all')).length,1);assert.equal((await provider.prState(binding,firstPr)).user.login,editor.login);
    for(const token of [remote.controllerToken,chiefToken,editorToken,...remote.actorTokens]){
      const denied=await remote.raw('/repos/'+remote.full+'/pulls/'+firstPr+'/merge','POST',{Do:'merge',head_commit_id:row.changes!.sha},'token '+token);assert.equal(denied.ok,false,'Non-chief merge must be denied');
    }
    for(const token of [remote.controllerToken,chiefToken,editorToken]){
      const denied=await remote.raw('/repos/'+remote.full+'/contents/pages/forbidden.md','POST',{branch:'main',message:'must fail',content:Buffer.from('forbidden').toString('base64')},'token '+token);assert.equal(denied.ok,false,'Protected main must reject direct writes');
    }
    await flow.reject(id,row.sequence,actor('chief'));assert.equal((await provider.prState(binding,firstPr)).state,'closed');
    assert.equal(f.store.get(id)!.issue!.issueId,row.issue!.issueId);await stage();await review();await flow.finalPr(id,f.store.get(id)!.sequence,actor('editor-1'));
    await flow.approve(id,f.store.get(id)!.sequence,actor('chief'));await flow.merge(id,f.store.get(id)!.sequence,actor('chief'));row=f.store.get(id)!;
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
      const configFile=path.join(f.dir,'receiver.json');writeFileSync(configFile,JSON.stringify({version:1,id:'synthetic',instance:f.instance,office:binding.id,repositoryId:binding.repositoryId,checkout,state,remote:git.remote,branch:'main',allowed:p.allowed,protected:p.protected,maxFiles:p.maxFiles,maxFileBytes:p.maxFileBytes,maxTotalBytes:p.maxTotalBytes,tokenFile,login:reader.login,caFile:process.env.NODE_EXTRA_CA_CERTS}),{mode:0o600});
      const counts={publish:0,merge:0,close:0};const mergeBy=provider.mergeBy.bind(provider),closeBy=provider.closeBy.bind(provider);
      provider.mergeBy=async(...args)=>{counts.merge++;return mergeBy(...args);};provider.closeBy=async(...args)=>{counts.close++;return closeBy(...args);};
      const physical=new SshPublisher(publisher.target,async command=>{
        if((command as any).operation==='publish')counts.publish++;
        const result=spawnSync('python3',['-I',process.env.AOP_REQUEST_TEST_RECEIVER??'deploy/publisher/receiver.py','--config',configFile],{input:JSON.stringify(command),encoding:'utf8',timeout:60000});
        assert.equal(result.status,0,result.stdout+'\n'+result.stderr);const value=JSON.parse(result.stdout);assert.equal(value.ok,true);return value.result;
      });
      let active=new DocumentWorkflow(f.store,provider,binding,f.instance,new DocumentBlobs(path.join(f.dir,'blobs')),physical);
      await active.publish(id,()=>f.authority.receipt(f.store.get(id)!));row=f.store.get(id)!;
      const persistedReceipt=JSON.stringify(row.publication!.receipt);assert.equal(counts.publish,1);counts.publish=0;
      const sent=f.store.effects(id).find(e=>e.operation==='notify-chief'&&JSON.parse(e.payload).action==='publication')!;
      new RequestNotifications(f.store,binding,{ready:()=>true,deliver:()=>true}).deliver(row,sent,()=>f.authority.receipt(row));row=f.store.get(id)!;
      const sequence=row.sequence;await fence.release(true);f.store.close();
      fence=new ForgejoFence(path.join(f.dir,'owner.git'),identity,f.instance,binding.repositoryId,1);await fence.claim();
      restarted=new RequestStore(f.file,f.instance,false,()=>100);active=new DocumentWorkflow(restarted,provider,binding,f.instance,new DocumentBlobs(path.join(f.dir,'blobs')),physical);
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
      assert.equal(restarted.get(id)!.issue!.issueId,row.issue!.issueId);
    }else t.diagnostic('Physical receiver resume qualification requires non-root Linux; provider permission/rework assertions above still ran.');
  }finally{restarted?.close();if(fence)await fence.release(true).catch(()=>{});await remote.cleanup();}
});
